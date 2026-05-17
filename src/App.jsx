import { useState, useEffect, useCallback, useRef, createContext, useContext } from 'react';
import axios from 'axios';
import { io } from 'socket.io-client';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine
} from 'recharts';
import {
  Activity, Database, AlertTriangle, Clock, Volume2, VolumeX,
  Download, Wifi, WifiOff, Gauge, TrendingUp, TrendingDown,
  Minus, Sun, Moon, AlertCircle, ShieldAlert, History, BellOff,
  FileText, X, CheckCircle2, LogOut, User as UserIcon, Lock,
} from 'lucide-react';

import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';



// ─── Config ───────────────────────────────────────────────────────────────────
const SERVER_IP          = '10.18.110.244';
const API_BASE           = `http://${SERVER_IP}:5000`;
const API_URL            = `${API_BASE}/api/data`;
const ALERTS_URL         = `${API_BASE}/api/alerts`;
const ALARM_SUPPRESS_URL = `${API_BASE}/api/alarm/suppress`;
const ALARM_STATE_URL    = `${API_BASE}/api/alarm/state`;
const LOGIN_URL          = `${API_BASE}/api/auth/login`;
const ME_URL             = `${API_BASE}/api/auth/me`;
const CRITICAL_THRESHOLD = 10;
const WARNING_THRESHOLD  = 25;
const STALE_TIMEOUT_MS   = 30_000;

// Fix 3: Socket with reconnection backoff config
const socket = io(`http://${SERVER_IP}:5000`, {
  reconnection:        true,
  reconnectionAttempts: 15,
  reconnectionDelay:   1000,
  reconnectionDelayMax: 10000,
  timeout:             20000,
});

// 🔐 Axios interceptor: Auto-add JWT token to every API request
axios.interceptors.request.use((config) => {
  const token = localStorage.getItem('ims-token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// 🔐 Axios interceptor: Handle expired tokens
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && error.response?.data?.code === 'EXPIRED') {
      localStorage.removeItem('ims-token');
      localStorage.removeItem('ims-user');
      window.location.reload();
    }
    return Promise.reject(error);
  }
);

// ─── Auth Context ─────────────────────────────────────────────────────────────
const AuthContext = createContext();
const useAuth = () => useContext(AuthContext);

function AuthProvider({ children }) {
  const [user, setUser]       = useState(null);
  const [loading, setLoading] = useState(true);

  // On mount: check if there's a saved token and verify it
  useEffect(() => {
    const token = localStorage.getItem('ims-token');
    const savedUser = localStorage.getItem('ims-user');
    
    if (!token) {
      setLoading(false);
      return;
    }

    // Verify token is still valid by hitting /me endpoint
    axios.get(ME_URL)
      .then(res => {
        setUser(res.data.user);
      })
      .catch(() => {
        localStorage.removeItem('ims-token');
        localStorage.removeItem('ims-user');
      })
      .finally(() => setLoading(false));

    // Optimistic: use saved user while verifying
    if (savedUser) {
      try { setUser(JSON.parse(savedUser)); } catch (e) {}
    }
  }, []);

  const login = async (username, password) => {
    const res = await axios.post(LOGIN_URL, { username, password });
    localStorage.setItem('ims-token', res.data.token);
    localStorage.setItem('ims-user', JSON.stringify(res.data.user));
    setUser(res.data.user);
    return res.data.user;
  };

  const logout = () => {
    localStorage.removeItem('ims-token');
    localStorage.removeItem('ims-user');
    setUser(null);
    if (socket.connected) socket.disconnect();
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── Theme ────────────────────────────────────────────────────────────────────
const ThemeContext = createContext();
const useTheme = () => useContext(ThemeContext);

function ThemeProvider({ children }) {
  const [isDark, setIsDark] = useState(() => {
    const saved = localStorage.getItem('ims-theme');
    if (saved) return saved === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const toggle = () => setIsDark(d => {
    localStorage.setItem('ims-theme', !d ? 'dark' : 'light');
    return !d;
  });
  const t = isDark ? {
    bg: '#020617', surface: '#0a0f1e', card: '#0f172a',
    border: '#1e293b', borderStrong: '#334155',
    text: '#f1f5f9', textMuted: '#94a3b8', textFaint: '#475569',
    topbar: '#080d1a',
  } : {
    bg: '#f0f4f8', surface: '#ffffff', card: '#f8fafc',
    border: '#e2e8f0', borderStrong: '#cbd5e1',
    text: '#0f172a', textMuted: '#475569', textFaint: '#94a3b8',
    topbar: '#ffffff',
  };
  return <ThemeContext.Provider value={{ isDark, toggle, t }}>{children}</ThemeContext.Provider>;
}




// ─── Helpers ──────────────────────────────────────────────────────────────────
function getDistanceStatus(d) {
  if (d <= 0)                 return { label: 'NO SIGNAL', color: '#64748b', darkBg: '#1e293b', lightBg: '#f1f5f9', level: 'idle'     };
  if (d < CRITICAL_THRESHOLD) return { label: 'CRITICAL',  color: '#ef4444', darkBg: '#450a0a', lightBg: '#fef2f2', level: 'critical'  };
  if (d < WARNING_THRESHOLD)  return { label: 'WARNING',   color: '#f59e0b', darkBg: '#451a03', lightBg: '#fffbeb', level: 'warning'   };
  return                             { label: 'NORMAL',    color: '#22c55e', darkBg: '#052e16', lightBg: '#f0fdf4', level: 'normal'    };
}

function timeAgo(date) {
  const s = Math.floor((Date.now() - date) / 1000);
  if (s < 60)  return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

// ─── Sub-components ───────────────────────────────────────────────────────────
function CustomTooltip({ active, payload, label }) {
  const { t } = useTheme();
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: t.surface, border: `1px solid ${t.border}`, borderRadius: 8, padding: '8px 14px', fontSize: 13 }}>
      <div style={{ color: t.textMuted, marginBottom: 4 }}>{label}</div>
      <div style={{ color: '#38bdf8', fontWeight: 700, fontSize: 16 }}>
        {payload[0].value}<span style={{ fontSize: 12, color: t.textFaint, marginLeft: 4 }}>cm</span>
      </div>
    </div>
  );
}

function CompactStatCard({ label, value, unit, icon: Icon, accent }) {
  const { t } = useTheme();
  return (
    <div style={{
      background: t.card, border: `1px solid ${t.border}`, borderTop: `2px solid ${accent}`,
      borderRadius: 10, padding: '10px 12px',
      display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
      position: 'relative', overflow: 'hidden', minHeight: 0,
    }}>
      <div style={{ position: 'absolute', right: -10, top: -10, width: 60, height: 60, borderRadius: '50%', background: `${accent}18` }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', position: 'relative', zIndex: 1 }}>
        <span style={{ fontSize: 10, letterSpacing: '0.1em', color: t.textFaint, fontWeight: 600, textTransform: 'uppercase' }}>{label}</span>
        <Icon size={13} color={accent} />
      </div>
      <div style={{ fontSize: 22, fontWeight: 800, color: t.text, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums', position: 'relative', zIndex: 1 }}>
        {value}{unit && <span style={{ fontSize: 11, color: t.textFaint, marginLeft: 4 }}>{unit}</span>}
      </div>
    </div>
  );
}

function SignalBadge({ status }) {
  const { isDark } = useTheme();
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8,
      background: isDark ? status.darkBg : status.lightBg,
      border: `1px solid ${status.color}50`, borderRadius: 8, padding: '10px 16px',
    }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: status.color, display: 'inline-block', animation: status.level === 'critical' ? 'blink 0.6s infinite' : 'none' }} />
      <span style={{ fontSize: 12, fontWeight: 700, color: status.color, letterSpacing: '0.08em' }}>{status.label}</span>
    </div>
  );
}

function TrendIcon({ data }) {
  if (data.length < 2) return <Minus size={16} color="#64748b" />;
  const last = data[data.length - 1].distance, prev = data[data.length - 2].distance;
  if (last < prev) return <TrendingDown size={16} color="#22c55e" />;
  if (last > prev) return <TrendingUp   size={16} color="#ef4444" />;
  return <Minus size={16} color="#64748b" />;
}

// ─── Fix 1: Stale Data Banner ─────────────────────────────────────────────────
function StaleBanner({ isStale, lastUpdate }) {
  const { isDark } = useTheme();
  if (!isStale) return null;
  return (
    <div style={{
      background: isDark ? '#1c1917' : '#fefce8',
      border: '1px solid #ca8a0460',
      borderLeft: '4px solid #ca8a04',
      borderRadius: 10, padding: '12px 18px', marginBottom: 24,
      display: 'flex', alignItems: 'center', gap: 12,
    }}>
      <AlertCircle size={18} color="#ca8a04" />
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: '#ca8a04', letterSpacing: '0.05em' }}>STALE DATA — SENSOR MAY BE OFFLINE</div>
        <div style={{ fontSize: 12, color: '#ca8a04', opacity: 0.8, marginTop: 2 }}>
          No new reading received for {lastUpdate ? timeAgo(lastUpdate) : '—'}. Check Pico-2W connection.
        </div>
      </div>
    </div>
  );
}

// ─── Alert Banner ─────────────────────────────────────────────────────────────
function AlertBanner({ distStatus, latestDistance }) {
  const { isDark } = useTheme();
  if (distStatus.level === 'idle' || distStatus.level === 'normal') return null;
  const isCrit = distStatus.level === 'critical';
  return (
    <div style={{
      background: isDark ? distStatus.darkBg : distStatus.lightBg,
      border: `1px solid ${distStatus.color}60`, borderLeft: `4px solid ${distStatus.color}`,
      borderRadius: 10, padding: '14px 20px', marginBottom: 24,
      display: 'flex', alignItems: 'center', gap: 14,
      animation: isCrit ? 'blink 1s infinite' : 'none',
    }}>
      <AlertTriangle size={20} color={distStatus.color} />
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: distStatus.color, letterSpacing: '0.05em' }}>
          {isCrit ? 'CRITICAL — OBJECT TOO CLOSE' : 'WARNING — PROXIMITY ALERT'}
        </div>
        <div style={{ fontSize: 12, color: distStatus.color, opacity: 0.8, marginTop: 3 }}>
          {isCrit
            ? `Distance: ${latestDistance} cm · Threshold: ${CRITICAL_THRESHOLD} cm · Section A`
            : `Distance: ${latestDistance} cm · Below warning threshold of ${WARNING_THRESHOLD} cm`}
        </div>
      </div>
    </div>
  );
}

// ─── Fix 2: Alert History Panel ───────────────────────────────────────────────
function AlertHistory({ alerts }) {
  const { t } = useTheme();
  return (
    <div style={{ background: t.surface, border: `1px solid ${t.border}`, borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexShrink: 0 }}>
        <History size={14} color={t.textFaint} />
        <span style={{ fontSize: 12, fontWeight: 500, color: t.textMuted, letterSpacing: '0.05em' }}>ALERT HISTORY</span>
        <span style={{ marginLeft: 'auto', fontSize: 10, color: t.textFaint }}>{alerts.length} recent</span>
      </div>

      {alerts.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '24px 0', fontSize: 12, color: t.textFaint, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          No alerts logged this session
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
          {alerts.map((a, i) => {
            const isCrit = a.level === 'CRITICAL';
            const color  = isCrit ? '#ef4444' : '#f59e0b';
            return (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: 10,
                background: t.card, border: `1px solid ${t.border}`,
                borderLeft: `3px solid ${color}`, borderRadius: 6,
                padding: '8px 10px', flexShrink: 0,
              }}>
                <ShieldAlert size={13} color={color} style={{ flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color }}>{a.level}</span>
                    <span style={{ fontSize: 10, color: t.textFaint }}>{new Date(a.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <div style={{ fontSize: 10, color: t.textFaint, marginTop: 2 }}>
                    {a.machine_id} · {a.distance} cm · threshold {a.threshold} cm
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Fix 3: Top Bar with reconnection state ───────────────────────────────────
function TopBar({ connectionStatus, reconnectAttempt, isMuted, setIsMuted, exportToCSV, onOpenPdfModal }) {
  const { isDark, toggle, t } = useTheme();
  const { user } = useAuth();
  const isOnline = connectionStatus === 'Online';
  const isReconnecting = connectionStatus === 'Reconnecting';

  const connColor = isOnline ? '#22c55e' : isReconnecting ? '#f59e0b' : '#ef4444';
  const iconBtn   = { background: t.card, border: `1px solid ${t.border}`, borderRadius: 6, padding: '5px 10px', cursor: 'pointer', display: 'flex', alignItems: 'center' };

  // Role-based feature visibility
  const canExport = user?.role === 'admin' || user?.role === 'operator';

  return (
    <div style={{ background: t.topbar, borderBottom: `1px solid ${t.border}`, padding: '0 14px', height: 50, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, zIndex: 100, gap: 12, minWidth: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexShrink: 1 }}>
        <div style={{ width: 30, height: 30, borderRadius: 8, background: 'linear-gradient(135deg, #0ea5e9, #6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Gauge size={15} color="#fff" />
        </div>
        <div style={{ minWidth: 0, overflow: 'hidden' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: t.text, letterSpacing: '0.04em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>INDUSTRIAL MONITORING SYSTEM</div>
          <div style={{ fontSize: 9, color: t.textFaint, letterSpacing: '0.1em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>PICO-2W · SECTION A</div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {/* Connection Status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: t.card, border: `1px solid ${connColor}40`, borderRadius: 6, padding: '4px 8px' }}>
          {isOnline ? <Wifi size={12} color={connColor} /> : <WifiOff size={12} color={connColor} />}
          <span style={{ fontSize: 10, color: connColor, fontWeight: 600 }}>
            {isReconnecting ? `${reconnectAttempt}/15` : connectionStatus.toUpperCase()}
          </span>
        </div>

        {/* 🌗 Prominent Theme Toggle — pill-style with both icons visible */}
        <button
          onClick={toggle}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            background: t.card, border: `1px solid ${t.border}`,
            borderRadius: 20, padding: '3px', cursor: 'pointer',
            position: 'relative', minWidth: 56,
          }}
        >
          {/* Active background pill */}
          <div style={{
            position: 'absolute',
            left: isDark ? 'calc(50% + 1px)' : 3,
            top: 3, bottom: 3,
            width: 'calc(50% - 4px)',
            background: isDark ? '#1e293b' : '#fef3c7',
            borderRadius: 16,
            transition: 'left 0.25s ease',
          }} />
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 24, height: 22, position: 'relative', zIndex: 1,
          }}>
            <Sun size={13} color={!isDark ? '#f59e0b' : t.textFaint} strokeWidth={2.5} />
          </div>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 24, height: 22, position: 'relative', zIndex: 1,
          }}>
            <Moon size={13} color={isDark ? '#818cf8' : t.textFaint} strokeWidth={2.5} />
          </div>
        </button>

        <button onClick={() => setIsMuted(m => !m)} style={iconBtn} title={isMuted ? 'Unmute' : 'Mute'}>
          {isMuted ? <VolumeX size={14} color="#ef4444" /> : <Volume2 size={14} color="#38bdf8" />}
        </button>
        {canExport && (
          <button onClick={exportToCSV} style={{ ...iconBtn, gap: 4, padding: '4px 8px', color: t.textMuted, fontSize: 10 }} title="Export CSV">
            <Download size={12} /> CSV
          </button>
        )}
        {canExport && onOpenPdfModal && (
          <button onClick={onOpenPdfModal} style={{
            display: 'flex', alignItems: 'center', gap: 4,
            background: 'linear-gradient(135deg, #2563eb, #6366f1)',
            border: 'none', borderRadius: 6, padding: '5px 10px',
            cursor: 'pointer', color: '#fff', fontSize: 10, fontWeight: 700,
            fontFamily: 'inherit', letterSpacing: '0.02em',
            whiteSpace: 'nowrap',
          }} title="Generate PDF Report">
            <FileText size={12} /> REPORT
          </button>
        )}
        <UserBadge />
      </div>
    </div>
  );
}

// ─── Virtual LED Indicator ────────────────────────────────────────────────────
// Mirrors the physical RGB LED on the Pico in real-time.
// Critical = pulsing red, Warning = solid amber, Normal = solid green, Idle = gray.
function VirtualLED({ distStatus, isStale }) {
  const { isDark, t } = useTheme();
  const isCritical = distStatus.level === 'critical';
  const isIdle     = isStale || distStatus.level === 'idle';

  const ledColor = isIdle ? '#64748b' : distStatus.color;

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10,
      background: t.card, border: `1px solid ${t.border}`, borderRadius: 10,
      padding: '8px 12px', flex: 1,
    }}>
      <div style={{
        width: 28, height: 28, borderRadius: '50%',
        background: ledColor, flexShrink: 0,
        boxShadow: isIdle
          ? `0 0 0 2px ${ledColor}20`
          : `0 0 14px ${ledColor}99, 0 0 5px ${ledColor}, inset 0 0 8px ${ledColor}40`,
        animation: isCritical ? 'ledPulse 0.5s ease-in-out infinite' : 'none',
        transition: 'background 0.3s, box-shadow 0.3s',
        position: 'relative',
      }}>
        <div style={{
          position: 'absolute', top: 4, left: 6,
          width: 8, height: 6, borderRadius: '50%',
          background: 'rgba(255,255,255,0.35)',
          filter: 'blur(1px)',
        }} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span style={{ fontSize: 9, letterSpacing: '0.1em', color: t.textFaint, fontWeight: 600 }}>LED</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: ledColor, letterSpacing: '0.05em' }}>
          {isIdle ? 'OFF' : distStatus.label}
        </span>
      </div>
    </div>
  );
}

// ─── Stop Alarm Button ────────────────────────────────────────────────────────
// Sends a command to the backend that suppresses the physical LED blinking
// and Telegram alerts for 60 seconds. Auto-resumes after timeout.
function StopAlarmButton({ distStatus, alarmSuppressed, suppressedUntil, onSuppress }) {
  const { isDark } = useTheme();
  const { user } = useAuth();
  const [countdown, setCountdown] = useState(0);

  // Role check: viewers cannot suppress alarms
  const canSuppress = user?.role === 'admin' || user?.role === 'operator';

  // Update countdown timer when alarm is suppressed
  useEffect(() => {
    if (!alarmSuppressed || !suppressedUntil) {
      setCountdown(0);
      return;
    }
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.floor((suppressedUntil - Date.now()) / 1000));
      setCountdown(remaining);
    };
    updateCountdown();
    const interval = setInterval(updateCountdown, 500);
    return () => clearInterval(interval);
  }, [alarmSuppressed, suppressedUntil]);

  const isCritical = distStatus.level === 'critical';
  const showButton = (isCritical || alarmSuppressed) && canSuppress;

  if (!showButton) return null;

  if (alarmSuppressed) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8,
        background: isDark ? '#1e293b' : '#f1f5f9',
        border: `1px solid ${isDark ? '#475569' : '#cbd5e1'}`,
        borderRadius: 8, padding: '8px 12px',
        marginTop: 8, width: '100%',
      }}>
        <BellOff size={14} color={isDark ? '#94a3b8' : '#64748b'} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: isDark ? '#94a3b8' : '#64748b', letterSpacing: '0.05em' }}>
            ALARM MUTED
          </div>
          <div style={{ fontSize: 9, color: isDark ? '#64748b' : '#94a3b8', marginTop: 1 }}>
            Auto-resume in {countdown}s
          </div>
        </div>
      </div>
    );
  }

  return (
    <button onClick={onSuppress} style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
      background: '#dc2626', border: 'none', borderRadius: 8,
      padding: '8px 12px', color: '#fff', fontWeight: 700,
      fontSize: 11, letterSpacing: '0.05em', cursor: 'pointer',
      animation: 'blink 0.6s infinite',
      fontFamily: 'inherit',
      marginTop: 8, width: '100%',
    }}>
      <BellOff size={13} />
      STOP ALARM (60s)
    </button>
  );
}

// ─── PDF Report Modal ─────────────────────────────────────────────────────────
// Beautiful modal for configuring and generating PDF reports.
// Lets the user pick: data range, included sections, and report type.
function PDFReportModal({ isOpen, onClose, data, alerts, sessionMin, sessionMax, readingCount }) {
  const { isDark, t } = useTheme();
  const [reportType, setReportType] = useState('full');
  const [includeChart, setIncludeChart] = useState(true);
  const [includeAlerts, setIncludeAlerts] = useState(true);
  const [includeSummary, setIncludeSummary] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState(false);

  // Reset success state when modal reopens
  useEffect(() => {
    if (isOpen) setGenerated(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const doc = new jsPDF();
      const pageWidth = doc.internal.pageSize.getWidth();
      let y = 20;

      // ─── Header / Title ───
      doc.setFillColor(41, 128, 185);
      doc.rect(0, 0, pageWidth, 35, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(20);
      doc.setFont(undefined, 'bold');
      doc.text('Smart-Heim Industrial Report', 14, 18);
      doc.setFontSize(10);
      doc.setFont(undefined, 'normal');
      doc.text('Real-time IoT Monitoring · Section A', 14, 26);

      y = 45;
      doc.setTextColor(60, 60, 60);
      doc.setFontSize(9);
      doc.text(`Generated: ${new Date().toLocaleString()}`, 14, y);
      doc.text(`Machine ID: PRINTER_01`, 14, y + 5);
      doc.text(`Report Type: ${reportType === 'full' ? 'Full Report' : reportType === 'alerts' ? 'Alerts Only' : 'Summary Only'}`, 14, y + 10);
      y += 20;

      // ─── Summary Section ───
      if (includeSummary) {
        doc.setFontSize(13);
        doc.setFont(undefined, 'bold');
        doc.setTextColor(41, 128, 185);
        doc.text('Summary Statistics', 14, y);
        y += 7;
        doc.setDrawColor(41, 128, 185);
        doc.line(14, y, pageWidth - 14, y);
        y += 6;

        const summaryRows = [
          ['Total Readings', String(readingCount)],
          ['Session Min Distance', sessionMin === Infinity ? '—' : `${sessionMin} cm`],
          ['Session Max Distance', sessionMax === -Infinity ? '—' : `${sessionMax} cm`],
          ['Critical Alerts', String(alerts.filter(a => a.level === 'CRITICAL').length)],
          ['Warning Alerts', String(alerts.filter(a => a.level === 'WARNING').length)],
        ];

        autoTable(doc, {
          startY: y,
          body: summaryRows,
          theme: 'plain',
          styles: { fontSize: 10, cellPadding: 3 },
          columnStyles: {
            0: { fontStyle: 'bold', textColor: [60, 60, 60], cellWidth: 60 },
            1: { textColor: [40, 40, 40] }
          },
        });
        y = doc.lastAutoTable.finalY + 12;
      }

      // ─── Sensor Data Table ───
      if (reportType !== 'alerts' && includeChart && data.length > 0) {
        if (y > 200) { doc.addPage(); y = 20; }
        doc.setFontSize(13);
        doc.setFont(undefined, 'bold');
        doc.setTextColor(41, 128, 185);
        doc.text('Sensor Readings', 14, y);
        y += 7;
        doc.setDrawColor(41, 128, 185);
        doc.line(14, y, pageWidth - 14, y);
        y += 4;

        const dataRows = data.map(item => {
          let status = 'NORMAL';
          if (item.distance < CRITICAL_THRESHOLD) status = 'CRITICAL';
          else if (item.distance < WARNING_THRESHOLD) status = 'WARNING';
          return [
            new Date(item.timestamp).toLocaleTimeString(),
            `${item.distance.toFixed(2)} cm`,
            status
          ];
        });

        autoTable(doc, {
          startY: y,
          head: [['Time', 'Distance', 'Status']],
          body: dataRows,
          theme: 'striped',
          headStyles: { fillColor: [41, 128, 185], textColor: 255, fontSize: 10 },
          styles: { fontSize: 9, cellPadding: 2.5 },
          alternateRowStyles: { fillColor: [245, 248, 252] },
          didParseCell: (data) => {
            if (data.section === 'body' && data.column.index === 2) {
              const status = data.cell.text[0];
              if (status === 'CRITICAL') data.cell.styles.textColor = [220, 38, 38];
              else if (status === 'WARNING') data.cell.styles.textColor = [217, 119, 6];
              else data.cell.styles.textColor = [22, 163, 74];
            }
          }
        });
        y = doc.lastAutoTable.finalY + 12;
      }

      // ─── Alerts Table ───
      if (reportType !== 'summary' && includeAlerts && alerts.length > 0) {
        if (y > 200) { doc.addPage(); y = 20; }
        doc.setFontSize(13);
        doc.setFont(undefined, 'bold');
        doc.setTextColor(220, 38, 38);
        doc.text('Alert Log', 14, y);
        y += 7;
        doc.setDrawColor(220, 38, 38);
        doc.line(14, y, pageWidth - 14, y);
        y += 4;

        const alertRows = alerts.map(a => [
          new Date(a.timestamp).toLocaleString(),
          a.machine_id,
          a.level,
          `${a.distance} cm`,
          `${a.threshold} cm`
        ]);

        autoTable(doc, {
          startY: y,
          head: [['Timestamp', 'Machine', 'Level', 'Distance', 'Threshold']],
          body: alertRows,
          theme: 'striped',
          headStyles: { fillColor: [220, 38, 38], textColor: 255, fontSize: 10 },
          styles: { fontSize: 9, cellPadding: 2.5 },
          alternateRowStyles: { fillColor: [254, 242, 242] },
        });
      }

      // ─── Footer on every page ───
      const pageCount = doc.internal.getNumberOfPages();
      for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFontSize(8);
        doc.setTextColor(150, 150, 150);
        doc.text(
          `Page ${i} of ${pageCount} · Smart-Heim IoT System`,
          pageWidth / 2,
          doc.internal.pageSize.getHeight() - 8,
          { align: 'center' }
        );
      }

      // Save
      const filename = `SmartHeim_Report_${new Date().toISOString().slice(0, 10)}_${Date.now()}.pdf`;
      doc.save(filename);
      
      setGenerated(true);
      setTimeout(() => {
        setGenerated(false);
        onClose();
      }, 1500);
    } catch (err) {
      console.error('PDF generation failed:', err);
      alert('Failed to generate PDF: ' + err.message);
    } finally {
      setGenerating(false);
    }
  };

  const reportOptions = [
    { id: 'full',    label: 'Full Report',     desc: 'Summary + Readings + Alerts' },
    { id: 'alerts',  label: 'Alerts Only',     desc: 'Critical & warning events' },
    { id: 'summary', label: 'Summary Only',    desc: 'Statistics overview' },
  ];

  const overlayBg = isDark ? 'rgba(0,0,0,0.7)' : 'rgba(15,23,42,0.5)';

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      background: overlayBg, backdropFilter: 'blur(4px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 20, animation: 'fadeUp 0.2s ease',
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: t.surface, border: `1px solid ${t.border}`,
        borderRadius: 14, padding: 0, width: '100%', maxWidth: 520,
        maxHeight: '90vh', overflow: 'auto',
        boxShadow: '0 20px 60px rgba(0,0,0,0.4)',
      }}>
        {/* Header */}
        <div style={{
          padding: '20px 24px', borderBottom: `1px solid ${t.border}`,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: 'linear-gradient(135deg, #2563eb 0%, #6366f1 100%)',
          borderRadius: '14px 14px 0 0',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 38, height: 38, borderRadius: 10,
              background: 'rgba(255,255,255,0.2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <FileText size={20} color="#fff" />
            </div>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#fff' }}>Generate Report</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.85)', marginTop: 2 }}>
                Configure your PDF export
              </div>
            </div>
          </div>
          <button onClick={onClose} style={{
            background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 8,
            width: 32, height: 32, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#fff',
          }}>
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 24 }}>
          
          {/* Report Type */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: t.textFaint, letterSpacing: '0.08em', marginBottom: 10 }}>
              REPORT TYPE
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {reportOptions.map(opt => (
                <button key={opt.id} onClick={() => setReportType(opt.id)} style={{
                  display: 'flex', alignItems: 'center', gap: 12,
                  padding: '12px 14px',
                  background: reportType === opt.id ? '#2563eb15' : t.card,
                  border: `1.5px solid ${reportType === opt.id ? '#2563eb' : t.border}`,
                  borderRadius: 10, cursor: 'pointer',
                  textAlign: 'left', fontFamily: 'inherit',
                  transition: 'all 0.2s',
                }}>
                  <div style={{
                    width: 18, height: 18, borderRadius: '50%',
                    border: `2px solid ${reportType === opt.id ? '#2563eb' : t.border}`,
                    background: reportType === opt.id ? '#2563eb' : 'transparent',
                    flexShrink: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    {reportType === opt.id && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff' }} />}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: t.text }}>{opt.label}</div>
                    <div style={{ fontSize: 11, color: t.textFaint, marginTop: 2 }}>{opt.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Include Sections */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: t.textFaint, letterSpacing: '0.08em', marginBottom: 10 }}>
              INCLUDE SECTIONS
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                { id: 'summary', label: 'Summary Statistics', state: includeSummary, setter: setIncludeSummary, disabled: false },
                { id: 'chart',   label: 'Sensor Readings Table', state: includeChart, setter: setIncludeChart, disabled: reportType === 'alerts' },
                { id: 'alerts',  label: 'Alert Log', state: includeAlerts, setter: setIncludeAlerts, disabled: reportType === 'summary' },
              ].map(opt => (
                <label key={opt.id} style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  padding: '10px 12px',
                  background: t.card, border: `1px solid ${t.border}`,
                  borderRadius: 8, cursor: opt.disabled ? 'not-allowed' : 'pointer',
                  opacity: opt.disabled ? 0.45 : 1,
                }}>
                  <input
                    type="checkbox"
                    checked={opt.disabled ? false : opt.state}
                    onChange={(e) => !opt.disabled && opt.setter(e.target.checked)}
                    disabled={opt.disabled}
                    style={{ width: 16, height: 16, accentColor: '#2563eb', cursor: opt.disabled ? 'not-allowed' : 'pointer' }}
                  />
                  <span style={{ fontSize: 13, color: t.text }}>{opt.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Data preview */}
          <div style={{
            background: t.card, border: `1px solid ${t.border}`, borderRadius: 8,
            padding: '12px 14px', marginBottom: 20,
            display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12,
          }}>
            <div>
              <div style={{ fontSize: 10, color: t.textFaint, letterSpacing: '0.05em' }}>READINGS</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: t.text, marginTop: 2 }}>{data.length}</div>
            </div>
            <div>
              <div style={{ fontSize: 10, color: t.textFaint, letterSpacing: '0.05em' }}>ALERTS</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#ef4444', marginTop: 2 }}>{alerts.length}</div>
            </div>
            <div>
              <div style={{ fontSize: 10, color: t.textFaint, letterSpacing: '0.05em' }}>FORMAT</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: t.text, marginTop: 2 }}>PDF</div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div style={{
          padding: '16px 24px', borderTop: `1px solid ${t.border}`,
          display: 'flex', gap: 10, justifyContent: 'flex-end',
        }}>
          <button onClick={onClose} disabled={generating} style={{
            padding: '10px 18px', background: 'transparent',
            border: `1px solid ${t.border}`, borderRadius: 8,
            color: t.textMuted, fontSize: 13, fontWeight: 600,
            cursor: generating ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
          }}>
            Cancel
          </button>
          <button onClick={handleGenerate} disabled={generating || generated} style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '10px 20px',
            background: generated ? '#22c55e' : '#2563eb',
            border: 'none', borderRadius: 8,
            color: '#fff', fontSize: 13, fontWeight: 700,
            cursor: generating || generated ? 'wait' : 'pointer',
            fontFamily: 'inherit',
            transition: 'background 0.3s',
          }}>
            {generated ? (
              <><CheckCircle2 size={15} /> Downloaded!</>
            ) : generating ? (
              <>Generating...</>
            ) : (
              <><Download size={15} /> Generate PDF</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Login Page ───────────────────────────────────────────────────────────────
function LoginPage() {
  const { login } = useAuth();
  const { isDark, toggle, t } = useTheme();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(username, password);
    } catch (err) {
      setError(err.response?.data?.error || 'Login failed. Check your credentials.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ 
      height: '100vh', width: '100vw', 
      background: t.bg, color: t.text,
      fontFamily: '"DM Mono","Fira Code",monospace',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      position: 'fixed', top: 0, left: 0, overflow: 'hidden',
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&display=swap');
        *{box-sizing:border-box;margin:0;padding:0}
        html,body,#root{height:100%!important;width:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;display:block!important;max-width:none!important;place-items:initial!important;}
        input{font-family:inherit;outline:none}
        input:focus{border-color:#3b82f6!important;box-shadow:0 0 0 3px #3b82f640}
      `}</style>

      {/* Theme toggle in corner */}
      <button onClick={toggle} style={{
        position: 'absolute', top: 20, right: 20,
        background: t.card, border: `1px solid ${t.border}`,
        borderRadius: 8, padding: '8px 12px', cursor: 'pointer',
        display: 'flex', alignItems: 'center', gap: 6,
        color: t.textMuted, fontSize: 12,
      }}>
        {isDark ? <Sun size={14} color="#f59e0b" /> : <Moon size={14} color="#6366f1" />}
        {isDark ? 'Light' : 'Dark'}
      </button>

      {/* Background decoration */}
      <div style={{
        position: 'absolute', top: '20%', left: '10%',
        width: 300, height: 300, borderRadius: '50%',
        background: 'radial-gradient(circle, #3b82f640, transparent 70%)',
        filter: 'blur(40px)', pointerEvents: 'none',
      }} />
      <div style={{
        position: 'absolute', bottom: '10%', right: '10%',
        width: 400, height: 400, borderRadius: '50%',
        background: 'radial-gradient(circle, #6366f140, transparent 70%)',
        filter: 'blur(40px)', pointerEvents: 'none',
      }} />

      {/* Login card */}
      <div style={{
        background: t.surface, border: `1px solid ${t.border}`,
        borderRadius: 16, padding: '40px',
        width: '100%', maxWidth: 420,
        boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
        position: 'relative', zIndex: 1,
      }}>
        {/* Logo & Title */}
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div style={{
            width: 64, height: 64, borderRadius: 14,
            background: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            marginBottom: 16,
            boxShadow: '0 8px 24px rgba(99, 102, 241, 0.3)',
          }}>
            <Gauge size={32} color="#fff" />
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, color: t.text, letterSpacing: '0.04em', marginBottom: 4 }}>
            INDUSTRIAL MONITORING
          </div>
          <div style={{ fontSize: 11, color: t.textFaint, letterSpacing: '0.1em' }}>
            SECURE LOGIN · v2.0
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div style={{
            background: '#dc262615', border: '1px solid #dc262640',
            borderRadius: 8, padding: '10px 14px', marginBottom: 16,
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <AlertCircle size={14} color="#dc2626" />
            <span style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>{error}</span>
          </div>
        )}

        {/* Username */}
        <div style={{ marginBottom: 16 }}>
          <label style={{ fontSize: 11, fontWeight: 600, color: t.textFaint, letterSpacing: '0.08em', marginBottom: 6, display: 'block' }}>
            USERNAME
          </label>
          <div style={{ position: 'relative' }}>
            <UserIcon size={15} color={t.textFaint} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
              placeholder="Enter your username"
              autoFocus
              style={{
                width: '100%', padding: '12px 14px 12px 38px',
                background: t.card, border: `1px solid ${t.border}`,
                borderRadius: 8, color: t.text, fontSize: 13,
                transition: 'border-color 0.2s, box-shadow 0.2s',
              }}
            />
          </div>
        </div>

        {/* Password */}
        <div style={{ marginBottom: 24 }}>
          <label style={{ fontSize: 11, fontWeight: 600, color: t.textFaint, letterSpacing: '0.08em', marginBottom: 6, display: 'block' }}>
            PASSWORD
          </label>
          <div style={{ position: 'relative' }}>
            <Lock size={15} color={t.textFaint} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
              placeholder="Enter your password"
              style={{
                width: '100%', padding: '12px 14px 12px 38px',
                background: t.card, border: `1px solid ${t.border}`,
                borderRadius: 8, color: t.text, fontSize: 13,
                transition: 'border-color 0.2s, box-shadow 0.2s',
              }}
            />
          </div>
        </div>

        {/* Submit button */}
        <button onClick={handleSubmit} disabled={loading || !username || !password} style={{
          width: '100%', padding: '12px',
          background: loading ? '#6b7280' : 'linear-gradient(135deg, #2563eb, #6366f1)',
          border: 'none', borderRadius: 8,
          color: '#fff', fontSize: 13, fontWeight: 700, letterSpacing: '0.05em',
          cursor: loading ? 'wait' : 'pointer',
          fontFamily: 'inherit',
          opacity: !username || !password ? 0.5 : 1,
        }}>
          {loading ? 'AUTHENTICATING...' : 'SIGN IN'}
        </button>

        {/* Default credentials hint */}
        <div style={{
          marginTop: 20, padding: '12px 14px',
          background: t.card, border: `1px solid ${t.border}`,
          borderRadius: 8, fontSize: 11, color: t.textFaint, lineHeight: 1.5,
        }}>
          <div style={{ fontWeight: 600, marginBottom: 4, color: t.textMuted }}>🔐 Default Login</div>
          <div>Username: <code style={{ color: t.text }}>admin</code></div>
          <div>Password: <code style={{ color: t.text }}>admin123</code></div>
          <div style={{ marginTop: 6, color: '#f59e0b' }}>⚠ Change immediately after first login</div>
        </div>
      </div>
    </div>
  );
}

// ─── User Badge in Top Bar ────────────────────────────────────────────────────
function UserBadge() {
  const { user, logout } = useAuth();
  const { t } = useTheme();
  const [open, setOpen] = useState(false);
  
  if (!user) return null;

  const roleColors = {
    admin:    { bg: '#dc262615', color: '#dc2626', label: 'ADMIN' },
    operator: { bg: '#2563eb15', color: '#2563eb', label: 'OPERATOR' },
    viewer:   { bg: '#6b728015', color: '#6b7280', label: 'VIEWER' },
  };
  const rc = roleColors[user.role] || roleColors.viewer;

  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => setOpen(!open)} style={{
        display: 'flex', alignItems: 'center', gap: 6,
        background: t.card, border: `1px solid ${t.border}`,
        borderRadius: 6, padding: '4px 8px', cursor: 'pointer',
      }}>
        <div style={{
          width: 22, height: 22, borderRadius: '50%',
          background: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: '#fff', fontSize: 10, fontWeight: 700,
        }}>
          {user.username.substring(0, 2).toUpperCase()}
        </div>
        <span style={{ fontSize: 11, color: t.text, fontWeight: 600 }}>{user.username}</span>
        <span style={{ 
          background: rc.bg, color: rc.color,
          fontSize: 8, fontWeight: 700, padding: '2px 5px',
          borderRadius: 3, letterSpacing: '0.05em',
        }}>{rc.label}</span>
      </button>
      
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{
            position: 'fixed', inset: 0, zIndex: 99,
          }} />
          <div style={{
            position: 'absolute', top: '100%', right: 0, marginTop: 8,
            background: t.surface, border: `1px solid ${t.border}`,
            borderRadius: 8, padding: 8, minWidth: 200, zIndex: 100,
            boxShadow: '0 10px 30px rgba(0,0,0,0.3)',
          }}>
            <div style={{ padding: '8px 10px', borderBottom: `1px solid ${t.border}`, marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: t.text }}>{user.fullName || user.username}</div>
              <div style={{ fontSize: 10, color: t.textFaint, marginTop: 2 }}>{user.role.toUpperCase()}</div>
            </div>
            <button onClick={() => { setOpen(false); logout(); }} style={{
              width: '100%', display: 'flex', alignItems: 'center', gap: 8,
              background: 'transparent', border: 'none', borderRadius: 6,
              padding: '8px 10px', cursor: 'pointer', color: '#dc2626',
              fontSize: 12, fontWeight: 600, fontFamily: 'inherit',
              textAlign: 'left',
            }}>
              <LogOut size={13} />
              Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Dashboard ────────────────────────────────────────────────────────────────
function Dashboard() {
  const { isDark, t } = useTheme();

  const [data, setData]                     = useState([]);
  const [latestDistance, setLatestDistance] = useState(0);
  const [connectionStatus, setConnStatus]   = useState('Connecting...');
  const [reconnectAttempt, setReconnAttempt]= useState(0);
  const [isMuted, setIsMuted]               = useState(false);
  const [lastUpdate, setLastUpdate]         = useState(null);
  const [isStale, setIsStale]               = useState(false);       // Fix 1
  const [sessionMin, setSessionMin]         = useState(Infinity);
  const [sessionMax, setSessionMax]         = useState(-Infinity);
  const [readingCount, setReadingCount]     = useState(0);
  const [alerts, setAlerts]                 = useState([]);          // Fix 2
  const [alarmSuppressed, setAlarmSuppressed] = useState(false);     // 🆕 Stop Alarm
  const [suppressedUntil, setSuppressedUntil] = useState(null);      // 🆕 Stop Alarm
  const [showPdfModal, setShowPdfModal]       = useState(false);     // 🆕 PDF Modal
  
  // 🆕 Ref tracks latest suppression state for socket listener (avoids stale closure)
  const alarmSuppressedRef = useRef(false);
  useEffect(() => {
    alarmSuppressedRef.current = alarmSuppressed;
  }, [alarmSuppressed]);

  const staleTimer = useRef(null);
  const distStatus = getDistanceStatus(latestDistance);
  const average    = data.length > 0
    ? (data.reduce((s, d) => s + d.distance, 0) / data.length).toFixed(1) : '—';

  // Fix 1: reset stale timer on each new reading
  const resetStaleTimer = useCallback((updateTime) => {
    setIsStale(false);
    setLastUpdate(updateTime);
    if (staleTimer.current) clearTimeout(staleTimer.current);
    staleTimer.current = setTimeout(() => setIsStale(true), STALE_TIMEOUT_MS);
  }, []);

  const playAlertSound = useCallback(() => {
    if (isMuted) return;
    try {
      const ctx  = new (window.AudioContext || window.webkitAudioContext)();
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'square';
      osc.frequency.setValueAtTime(1100, ctx.currentTime);
      osc.frequency.linearRampToValueAtTime(800, ctx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.start(); osc.stop(ctx.currentTime + 0.25);
    } catch (e) {}
  }, [isMuted]);

  // 🆕 Stop Alarm — suppress button handler
  const handleSuppressAlarm = useCallback(async () => {
    try {
      const res = await axios.post(ALARM_SUPPRESS_URL);
      setAlarmSuppressed(true);
      setSuppressedUntil(res.data.suppressedUntil);
      console.log('🔕 Alarm suppressed until', new Date(res.data.suppressedUntil).toLocaleTimeString());
    } catch (err) {
      console.error('❌ Failed to suppress alarm:', err);
    }
  }, []);

  // 🆕 Auto-clear suppression state when timer expires (UI side)
  useEffect(() => {
    if (!alarmSuppressed || !suppressedUntil) return;
    const remaining = suppressedUntil - Date.now();
    if (remaining <= 0) {
      setAlarmSuppressed(false);
      setSuppressedUntil(null);
      return;
    }
    const timeout = setTimeout(() => {
      setAlarmSuppressed(false);
      setSuppressedUntil(null);
    }, remaining);
    return () => clearTimeout(timeout);
  }, [alarmSuppressed, suppressedUntil]);

  const exportToCSV = () => {
    if (!data.length) return;
    const headers = 'Machine ID,Distance (cm),Status,Timestamp\n';
    const rows    = data.map(item => {
      const st = getDistanceStatus(item.distance).label;
      return `${item.machine_id || 'PRINTER_01'},${item.distance},${st},${new Date(item.timestamp).toLocaleString()}`;
    }).join('\n');
    const blob = new Blob([headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = `IoT_Report_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    // Load initial data
    axios.get(API_URL).then(res => {
      const fmt = res.data.reverse().map(item => ({
        ...item,
        time: new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      }));
      setData(fmt);
      if (fmt.length > 0) {
        const last = fmt[fmt.length - 1];
        setLatestDistance(last.distance);
        resetStaleTimer(new Date(last.timestamp));
        const ds = fmt.map(d => d.distance);
        setSessionMin(Math.min(...ds)); setSessionMax(Math.max(...ds));
        setReadingCount(fmt.length);
      }
      setConnStatus('Online');
    }).catch(() => setConnStatus('Offline'));

    // Fix 2: Load existing alert history
    axios.get(ALERTS_URL).then(res => setAlerts(res.data)).catch(() => {});

    // Fix 3: Detailed socket lifecycle events
    socket.on('connect',             () => { setConnStatus('Online');  setReconnAttempt(0); });
    socket.on('disconnect',          () => setConnStatus('Offline'));
    socket.on('reconnect_attempt',   (n) => { setConnStatus('Reconnecting'); setReconnAttempt(n); });
    socket.on('reconnect',           () => { setConnStatus('Online');  setReconnAttempt(0); });
    socket.on('reconnect_failed',    () => setConnStatus('Offline'));

    // socket.on('sensor-update', (newData) => {
    //   const fmt = {
    //     ...newData,
    //     time: new Date(newData.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    //   };
    //   setLatestDistance(fmt.distance);
    //   resetStaleTimer(new Date(newData.timestamp));   // Fix 1
    //   setReadingCount(c => c + 1);
    //   setSessionMin(m => Math.min(m, fmt.distance));
    //   setSessionMax(m => Math.max(m, fmt.distance));
    //   setData(prev => [...prev, fmt].slice(-30));
    //   if (newData.distance > 0 && newData.distance < CRITICAL_THRESHOLD) playAlertSound();
    // });


    socket.on('sensor-update', (newData) => {
      // 💡 newData.timestamp කියන්නේ Backend එකෙන් සේව් කරද්දී එවපු සත්‍ය වෙලාවයි.
      const serverTime = new Date(newData.timestamp);

      const fmt = {
        ...newData,
        time: serverTime.toLocaleTimeString([], { 
          hour: '2-digit', 
          minute: '2-digit', 
          second: '2-digit',
          hour12: false // Industrial dashboard එකකට 24-hour format එක වඩාත් ගැලපේ
        }),
      };

      setLatestDistance(fmt.distance);
      
      // Fix 1: සර්වර් එකේ වෙලාවට අනුවම Stale ටයිමර් එක රීසෙට් කිරීම
      resetStaleTimer(serverTime); 

      setReadingCount(c => c + 1);
      setSessionMin(m => Math.min(m, fmt.distance));
      setSessionMax(m => Math.max(m, fmt.distance));
      
      // ප්‍රස්ථාරයට අලුත් දත්ත එකතු කිරීම
      setData(prev => {
        const updated = [...prev, fmt];
        return updated.slice(-30); // අවසන් දත්ත 30 පමණක් තබා ගනී
      });

      // ඇලර්ට් සවුන්ඩ් එක ප්ලේ කිරීම (🆕 use ref to get current value, not stale closure)
      if (newData.distance > 0 && newData.distance < CRITICAL_THRESHOLD && !alarmSuppressedRef.current) {
        playAlertSound();
      }
    });

    // Fix 2: Receive new alert events in real time
    socket.on('alert-logged', (alert) => {
      setAlerts(prev => [alert, ...prev].slice(0, 50));
    });

    // 🆕 Stop Alarm: Listen for alarm state changes from any dashboard
    socket.on('alarm-suppressed', (state) => {
      console.log('🔕 Alarm suppressed (from socket)');
      setAlarmSuppressed(true);
      setSuppressedUntil(state.suppressedUntil);
    });

    socket.on('alarm-resumed', () => {
      console.log('🔔 Alarm resumed (from socket)');
      setAlarmSuppressed(false);
      setSuppressedUntil(null);
    });

    socket.on('alarm-state', (state) => {
      // Sent on connection — sync current state
      if (state.suppressed) {
        setAlarmSuppressed(true);
        setSuppressedUntil(state.suppressedUntil);
      }
    });

    // 🆕 Load initial alarm state on mount
    axios.get(ALARM_STATE_URL).then(res => {
      if (res.data.suppressed) {
        setAlarmSuppressed(true);
        setSuppressedUntil(res.data.suppressedUntil);
      }
    }).catch(() => {});

    return () => {
      socket.off('sensor-update');
      socket.off('alert-logged');
      socket.off('alarm-suppressed');
      socket.off('alarm-resumed');
      socket.off('alarm-state');
      socket.off('connect'); socket.off('disconnect');
      socket.off('reconnect_attempt'); socket.off('reconnect');
      socket.off('reconnect_failed');
      if (staleTimer.current) clearTimeout(staleTimer.current);
    };
  }, [playAlertSound, resetStaleTimer]);

  const card = { background: t.surface, border: `1px solid ${t.border}`, borderRadius: 12, padding: '14px 18px' };

  return (
    <div style={{ height: '100vh', width: '100vw', overflow: 'hidden', background: t.bg, fontFamily: '"DM Mono","Fira Code",monospace', color: t.text, transition: 'background 0.3s, color 0.3s', display: 'flex', flexDirection: 'column', position: 'fixed', top: 0, left: 0 }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&display=swap');
        *{box-sizing:border-box;margin:0;padding:0}
        html,body,#root{
          height:100%!important;
          width:100%!important;
          margin:0!important;
          padding:0!important;
          overflow:hidden!important;
          display:block!important;
          max-width:none!important;
          place-items:initial!important;
        }
        body{min-width:0!important}
        @keyframes blink{0%,100%{opacity:1}50%{opacity:0.25}}
        @keyframes ledPulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(0.88);opacity:0.5}}
        @keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
        .fc{animation:fadeUp .35s ease both}
        .fc:nth-child(1){animation-delay:.05s}.fc:nth-child(2){animation-delay:.1s}
        .fc:nth-child(3){animation-delay:.15s}.fc:nth-child(4){animation-delay:.2s}
        button{transition:opacity .15s,transform .15s;cursor:pointer}
        button:hover{opacity:.8;transform:translateY(-1px)}
        ::-webkit-scrollbar{width:4px;height:4px}
        ::-webkit-scrollbar-thumb{background:#334155;border-radius:4px}
        ::-webkit-scrollbar-track{background:transparent}
      `}</style>

      <TopBar
        connectionStatus={connectionStatus}
        reconnectAttempt={reconnectAttempt}
        isMuted={isMuted} setIsMuted={setIsMuted}
        exportToCSV={exportToCSV}
        onOpenPdfModal={() => setShowPdfModal(true)}
      />

      <PDFReportModal
        isOpen={showPdfModal}
        onClose={() => setShowPdfModal(false)}
        data={data}
        alerts={alerts}
        sessionMin={sessionMin}
        sessionMax={sessionMax}
        readingCount={readingCount}
      />

      <div style={{
        flex: 1, minHeight: 0, minWidth: 0,
        padding: '10px',
        display: 'grid',
        gridTemplateColumns: 'minmax(220px, 0.9fr) minmax(0, 2.5fr) minmax(220px, 0.9fr)',
        gridTemplateRows: 'auto 1fr',
        gap: '10px',
        overflow: 'hidden',
      }}>

        {/* Top: Stale + Alert banners (span full width, only show if needed) */}
        {(isStale || (distStatus.level !== 'idle' && distStatus.level !== 'normal')) && (
          <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <StaleBanner isStale={isStale} lastUpdate={lastUpdate} />
            <AlertBanner distStatus={distStatus} latestDistance={latestDistance} />
          </div>
        )}

        {/* LEFT COLUMN: Hero + Stats */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>

          {/* Hero — Live distance + LED + Stop alarm */}
          <div style={{ ...card, flex: '0 0 auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 10, letterSpacing: '0.12em', color: t.textFaint, fontWeight: 500 }}>LIVE DISTANCE</span>
              <TrendIcon data={data} />
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 56, fontWeight: 800, lineHeight: 1, color: isStale ? '#64748b' : distStatus.color, fontVariantNumeric: 'tabular-nums', transition: 'color 0.4s', letterSpacing: '-2px' }}>
                {latestDistance > 0 ? latestDistance : '—'}
              </span>
              <span style={{ fontSize: 18, color: t.textFaint }}>cm</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <VirtualLED distStatus={distStatus} isStale={isStale} />
              <SignalBadge status={isStale ? getDistanceStatus(0) : distStatus} />
            </div>
            {lastUpdate && (
              <div style={{ fontSize: 10, color: isStale ? '#ca8a04' : t.textFaint, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={10} />
                {isStale ? `⚠ ${timeAgo(lastUpdate)}` : `${lastUpdate.toLocaleTimeString()}`}
              </div>
            )}
            <StopAlarmButton 
              distStatus={distStatus}
              alarmSuppressed={alarmSuppressed}
              suppressedUntil={suppressedUntil}
              onSuppress={handleSuppressAlarm}
            />
          </div>

          {/* Stats — 2x2 grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, flex: '1 1 auto', minHeight: 0 }}>
            {[
              { label: 'Min',     value: sessionMin === Infinity  ? '—' : sessionMin,  unit: sessionMin !== Infinity  ? 'cm' : '', icon: TrendingDown, accent: '#22c55e' },
              { label: 'Max',     value: sessionMax === -Infinity ? '—' : sessionMax,  unit: sessionMax !== -Infinity ? 'cm' : '', icon: TrendingUp,   accent: '#38bdf8' },
              { label: 'Avg',     value: average,                                       unit: average !== '—' ? 'cm' : '',          icon: Activity,     accent: '#a78bfa' },
              { label: 'Total',   value: readingCount,                                  unit: '',                                    icon: Database,     accent: '#f59e0b' },
            ].map((c) => (
              <CompactStatCard key={c.label} label={c.label} value={c.value} unit={c.unit} icon={c.icon} accent={c.accent} />
            ))}
          </div>
        </div>

        {/* CENTER COLUMN: Big chart fills remaining space */}
        <div style={{ ...card, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexShrink: 0 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 500, color: t.textMuted, letterSpacing: '0.05em' }}>DISTANCE TELEMETRY</div>
              <div style={{ fontSize: 10, color: t.textFaint, marginTop: 2 }}>Rolling 30-reading window · live stream</div>
            </div>
            <div style={{ display: 'flex', gap: 12, fontSize: 10, color: t.textFaint }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 16, height: 2, background: '#f59e0b', display: 'inline-block', borderRadius: 2 }} /> WARN ({WARNING_THRESHOLD}cm)
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 16, height: 2, background: '#ef4444', display: 'inline-block', borderRadius: 2 }} /> CRIT ({CRITICAL_THRESHOLD}cm)
              </span>
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0, width: '100%' }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="distGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%"  stopColor={distStatus.color} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={distStatus.color} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="2 4" vertical={false} stroke={isDark ? '#1e293b' : '#f1f5f9'} />
                <XAxis dataKey="time" tick={{ fill: isDark ? '#334155' : '#94a3b8', fontSize: 10, fontFamily: 'inherit' }} tickLine={false} axisLine={{ stroke: isDark ? '#1e293b' : '#e2e8f0' }} interval="preserveStartEnd" />
                <YAxis domain={[0, 'auto']} tick={{ fill: isDark ? '#334155' : '#94a3b8', fontSize: 10, fontFamily: 'inherit' }} tickLine={false} axisLine={false} tickFormatter={v => `${v}cm`} />
                <Tooltip content={<CustomTooltip />} />
                <ReferenceLine y={WARNING_THRESHOLD}  stroke="#f59e0b" strokeDasharray="4 4" strokeWidth={1} />
                <ReferenceLine y={CRITICAL_THRESHOLD} stroke="#ef4444" strokeDasharray="4 4" strokeWidth={1} />
                <Area type="monotone" dataKey="distance" stroke={distStatus.color} strokeWidth={2} fill="url(#distGrad)" dot={false} activeDot={{ r: 4, fill: distStatus.color, strokeWidth: 0 }} animationDuration={300} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* RIGHT COLUMN: Alert History (full height) */}
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <AlertHistory alerts={alerts} />
        </div>
      </div>
    </div>
  );
}

// ─── Auth Gate: Shows login or dashboard based on auth state ──────────────────
function AuthGate() {
  const { user, loading } = useAuth();
  const { t } = useTheme();

  if (loading) {
    return (
      <div style={{
        height: '100vh', width: '100vw', position: 'fixed', top: 0, left: 0,
        background: t.bg, color: t.text,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: '"DM Mono","Fira Code",monospace',
      }}>
        <style>{`html,body,#root{height:100%!important;width:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;display:block!important;max-width:none!important;place-items:initial!important;}`}</style>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            width: 50, height: 50, borderRadius: '50%',
            border: `3px solid ${t.border}`,
            borderTopColor: '#3b82f6',
            animation: 'spin 0.8s linear infinite',
            margin: '0 auto 16px',
          }} />
          <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
          <div style={{ fontSize: 12, color: t.textFaint, letterSpacing: '0.1em' }}>VERIFYING SESSION...</div>
        </div>
      </div>
    );
  }

  return user ? <Dashboard /> : <LoginPage />;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </ThemeProvider>
  );
}