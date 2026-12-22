import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FiActivity, FiShield, FiCheck, FiCpu, FiDownload, FiGlobe, FiPower, FiRefreshCw,
  FiSave, FiTrash2, FiX, FiZap, FiAlertTriangle, FiInfo,
} from 'react-icons/fi';
import apiClient from '../services/api';
import { formatBytes } from '../utils/format';
import { errorMessageOf } from '../utils/errorMessage';
import { fmtDate } from '../utils/time';
import { downloadBlob } from '../utils/downloadBlob';
import { Button, Field, Tabs } from './ui';
import ConfirmModal from './ConfirmModal';
import './NodeDrawer.css';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const sessionName = (s: any) => s?.username || s?.common_name || '—';
const sessionID = (s: any) => (s?.username && s?.common_name && s.username !== s.common_name ? `#${s.common_name}` : '');
const sessionAddress = (s: any) => (
  s?.trusted_ip
    ? `${s.trusted_ip}${s.trusted_port ? `:${s.trusted_port}` : ''}`
    : (s?.peer || '')
);
const sessionPlatform = (s: any) => String(s?.platform || '').trim();
const sessionClient = (s: any) => String(s?.client || '').trim();

const versionAtLeast = (version: string, minimum: string) => {
  const current = String(version).replace(/^v/, '').split('-')[0].split('.').map(Number);
  const target = minimum.split('.').map(Number);
  if (current.some((part) => !Number.isFinite(part))) return true;
  for (let i = 0; i < target.length; i += 1) {
    const left = current[i] || 0;
    const right = target[i] || 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
};

const apiError = (e: any, fallback: any) => {
  const detail = e?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) return detail.map((d: any) => d?.msg || '').filter(Boolean).join(', ');
  if (typeof e?.response?.data?.msg === 'string') return e.response.data.msg;
  return fallback;
};

const OVPN_DEFAULTS = {
  MaxClients: 250,
  KeepalivePing: 10,
  KeepaliveTimeout: 60,
  RedirectGateway: true,
  BlockOutsideDns: true,
  ClientToClient: false,
  Mssfix: 0,
  TlsMin: '1.3',
  CipherFirst: 'aes-128-gcm',
  Verb: 3,
  LimitPolicy: 'reserve',
};

const NodeDrawer = ({
  node,
  initialTab = 'overview',
  onClose,
  onDelete,
  onDownloadAll,
  onChanged,
}: { node?: any; initialTab?: any; onClose?: any; onDelete?: any; onDownloadAll?: any; onChanged?: any }) => {
  const { t } = useTranslation();
  const drawerRef = useRef<any>(null);
  const previousFocusRef = useRef<any>(null);
  const onCloseRef = useRef<any>(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  const [tab, setTab] = useState(initialTab);
  const [status, setStatus] = useState<any>(null);
  const [statusState, setStatusState] = useState('loading');
  const [enabled, setEnabled] = useState(node?.status === true || node?.status === 'active');
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState<any>({});

  // Node endpoint edit state
  const [formData, setFormData] = useState({
    name: node?.name || '',
    address: node?.address || '',
    port: node?.port || 2083,
    ovpn_port: node?.ovpn_port || 1194,
    protocol: node?.protocol || 'udp',
    tunnel_address: node?.tunnel_address || '',
    key: '',
    cert: '',
  });

  // Settings state (DNS, IPv6, Extra Ports)
  const [dns1, setDns1] = useState('');
  const [dns2, setDns2] = useState('');
  const [ipv6On, setIpv6On] = useState(false);
  const [ipv6Prefix, setIpv6Prefix] = useState('');
  const [extraPorts, setExtraPorts] = useState(node?.extra_ports || '');
  const [ovpn, setOvpn] = useState({ ...OVPN_DEFAULTS });
  const [repinPrompt, setRepinPrompt] = useState<any>(null);
  const [restartConfirm, setRestartConfirm] = useState<any>(null);
  const [effective, setEffective] = useState<any>(null);
  const ipv6SeededRef = useRef(false);

  const setOvpnField = (key: any, value: any) => setOvpn((prev) => ({ ...prev, [key]: value }));

  useEffect(() => {
    if (node) {
      ipv6SeededRef.current = false;
      setEffective(null);
      setFormData({
        name: node.name || '',
        address: node.address || '',
        port: node.port || 2083,
        ovpn_port: node.ovpn_port || 1194,
        protocol: node.protocol || 'udp',
        tunnel_address: node.tunnel_address || '',
        key: '',
        cert: '',
      });
      setExtraPorts(node.extra_ports || '');
      setOvpn({ ...OVPN_DEFAULTS, ...(node.settings || {}) });
      setEnabled(node.status === true || node.status === 'active');
    }
  }, [node]);

  const setResult = (key: any, ok: any, text: any) => setResults((prev: any) => ({ ...prev, [key]: { ok, text } }));

  // Restart-safety: an apply that restarts OpenVPN drops every live
  // session. Preview classifies the change on the node (nodes >= 2.0.29);
  // older nodes fall back to a local prediction.
  const liveCount = () => {
    const d = status?.session_diagnostics;
    return d?.live_count ?? (Array.isArray(d?.live_sessions) ? d.live_sessions.length : 0);
  };

  const kindNote = (data: any) => {
    if (!data) return '';
    if (data.restart_required) {
      const n = Number(data.live_sessions);
      return ' ' + (Number.isFinite(n) && n > 0
        ? t('nodeRestartedClientsReconnect', '{{count}} live session(s) were connected and will reconnect.', { count: n })
        : t('nodeRestartedReconnecting', 'Clients are reconnecting.'));
    }
    if (data.hot_reload) return ' ' + t('nodeHotReloaded', 'Hot-reloaded — no disconnect.');
    return '';
  };

  const previewRestart = async (body: any, fallbackRestart: boolean) => {
    const fallback = { changed: fallbackRestart, restart: fallbackRestart, live: liveCount() };
    const version = status?.node_info?.version;
    if (version && !versionAtLeast(String(version), '2.0.29')) return fallback;
    try {
      const res = await apiClient.post(`/nodes/${node.id}/config-preview`, body);
      const data = res.data?.data;
      if (!data || data.preview_supported === false) return fallback;
      return {
        changed: Boolean(data.changed),
        restart: Boolean(data.restart_required),
        live: Number.isFinite(data.live_sessions) ? data.live_sessions : liveCount(),
      };
    } catch {
      return fallback;
    }
  };

  const restartMessage = (count: any) => t(
    'restartConfirmBody',
    'This will restart OpenVPN on {{node}}. {{count}} live session(s) will drop and reconnect — clients usually reconnect on their own within a few minutes.',
    { node: node.name, count },
  );

  // Run fn now, or first confirm with the live count when the change
  // restarts OpenVPN while sessions are connected.
  const guardRestart = async (opts: any) => {
    const pre = await previewRestart(opts.body, opts.fallbackRestart);
    if (pre.changed && pre.restart && pre.live > 0) {
      setRestartConfirm({ title: opts.title, message: restartMessage(pre.live), run: opts.run });
      return;
    }
    await opts.run();
  };

  const guardActionRestart = (title: any, run: any) => {
    const count = liveCount();
    if (count > 0) {
      setRestartConfirm({ title, message: restartMessage(count), run });
      return;
    }
    void run();
  };

  const loadStatus = useCallback(async () => {
    if (!node) return;
    setStatusState('loading');
    try {
      const res = await apiClient.get(`/nodes/${node.id}/status`);
      const data = res.data?.data || null;
      setStatus(data);
      if (data?.config && Object.keys(data.config).length > 0) {
        setEffective(data.config);
        if (!ipv6SeededRef.current) {
          ipv6SeededRef.current = true;
          setIpv6On(Boolean(data.config.enable_ipv6));
          if (data.config.ipv6_prefix) setIpv6Prefix(String(data.config.ipv6_prefix));
        }
      }
      if (data?.node?.extra_ports !== undefined) {
        setExtraPorts(data.node.extra_ports);
      }
      setStatusState('ready');
    } catch {
      setStatusState('error');
    }
  }, [node]);

  useEffect(() => { loadStatus(); }, [loadStatus]);

  useEffect(() => {
    if (!node) return undefined;
    previousFocusRef.current = document.activeElement;
    const dialog = drawerRef.current;
    if (dialog) {
      const firstInput = dialog.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
      if (firstInput) firstInput.focus();
      else if (dialog.querySelectorAll(FOCUSABLE)[0]) dialog.querySelectorAll(FOCUSABLE)[0].focus();
      else dialog.focus();
    }

    const onKeyDown = (e: any) => {
      if (e.key === 'Escape') { onCloseRef.current?.(); return; }
      if (e.key !== 'Tab' || !dialog) return;
      const focusable: any[] = Array.from(dialog.querySelectorAll(FOCUSABLE)).filter(
        (el: any) => !el.closest('[aria-hidden="true"]')
      );
      if (!focusable.length) { e.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [node]);

  const run = async (key: any, fn: any) => {
    setBusy(key);
    setResult(key, null, '');
    try {
      await fn();
    } catch (e: any) {
      setResult(key, false, apiError(e, t('nodeRequestFailed', 'The panel could not reach the node.')));
    } finally {
      setBusy('');
    }
  };

  const handleFormChange = (e: any) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const doApplyNodeEdit = () => run('edit', async () => {
    const payload: any = {
      name: formData.name.trim(),
      address: formData.address.trim(),
      port: Number(formData.port),
      ovpn_port: Number(formData.ovpn_port),
      protocol: formData.protocol || 'udp',
      tunnel_address: formData.tunnel_address.trim() || null,
      status: enabled,
    };
    if (formData.key.trim()) payload.key = formData.key.trim();
    if (formData.cert.trim()) payload.cert = formData.cert.trim();

    const res = await apiClient.put(`/nodes/${node.id}`, payload);
    const ok = Boolean(res.data?.success);
    setResult('edit', ok, res.data?.msg || (ok ? t('saved', 'Saved.') : t('nodeUpdateFailed', 'Could not update the node.')));
    if (ok) onChanged?.();
  });

  const applyNodeEdit = () => guardRestart({
    title: t('restartConfirmTitle', 'Restart OpenVPN?'),
    body: { protocol: formData.protocol || 'udp', ovpn_port: Number(formData.ovpn_port) },
    fallbackRestart: (formData.protocol || 'udp') !== (node.protocol || 'udp')
      || Number(formData.ovpn_port) !== Number(node.ovpn_port || 1194),
    run: doApplyNodeEdit,
  });

  const applyDns = () => run('dns', async () => {
    const body: any = {};
    if (dns1.trim()) body.dns1 = dns1.trim();
    if (dns2.trim()) body.dns2 = dns2.trim();
    const res = await apiClient.put(`/nodes/${node.id}/dns`, body);
    setResult('dns', Boolean(res.data?.success), (res.data?.msg || '') + (res.data?.success ? kindNote(res.data?.data) : ''));
    if (res.data?.success) { setDns1(''); setDns2(''); loadStatus(); }
  });

  const doApplyIpv6 = () => run('ipv6', async () => {
    const body: any = { enable_ipv6: ipv6On };
    if (ipv6Prefix.trim()) body.ipv6_prefix = ipv6Prefix.trim();
    const res = await apiClient.put(`/nodes/${node.id}/ipv6`, body);
    setResult('ipv6', Boolean(res.data?.success), (res.data?.msg || '') + (res.data?.success ? kindNote(res.data?.data) : ''));
    if (res.data?.success) loadStatus();
  });

  const applyIpv6 = () => guardRestart({
    title: t('restartConfirmTitle', 'Restart OpenVPN?'),
    body: { enable_ipv6: ipv6On, ...(ipv6Prefix.trim() ? { ipv6_prefix: ipv6Prefix.trim() } : {}) },
    // Without effective state (status not loaded yet) any IPv6 apply is
    // treated as restart-causing; with it, compare against the node.
    fallbackRestart: effective
      ? (ipv6On !== Boolean(effective.enable_ipv6)
        || (ipv6Prefix.trim() !== '' && ipv6Prefix.trim() !== String(effective.ipv6_prefix || '')))
      : true,
    run: doApplyIpv6,
  });

  const applyPorts = () => run('ports', async () => {
    const res = await apiClient.put(`/nodes/${node.id}/ports`, { extra_ports: extraPorts.trim() });
    const ok = Boolean(res.data?.success);
    setResult('ports', ok, (res.data?.msg || (ok ? t('saved', 'Saved.') : t('nodePortsSaveFailed', 'Failed to save extra ports'))) + (ok ? kindNote(res.data?.data) : ''));
    if (ok) onChanged?.();
  });

  const applyTuning = () => run('tuning', async () => {
    const settings = {
      MaxClients: Number(ovpn.MaxClients),
      KeepalivePing: Number(ovpn.KeepalivePing),
      KeepaliveTimeout: Number(ovpn.KeepaliveTimeout),
      RedirectGateway: Boolean(ovpn.RedirectGateway),
      BlockOutsideDns: Boolean(ovpn.BlockOutsideDns),
      ClientToClient: Boolean(ovpn.ClientToClient),
      Mssfix: Number(ovpn.Mssfix),
      TlsMin: ovpn.TlsMin,
      CipherFirst: ovpn.CipherFirst,
      Verb: Number(ovpn.Verb),
      LimitPolicy: ovpn.LimitPolicy,
    };
    const res = await apiClient.put(`/nodes/${node.id}/settings`, { settings });
    const ok = Boolean(res.data?.success);
    setResult('tuning', ok, (res.data?.msg || (ok ? t('saved', 'Saved.') : t('nodeUpdateFailed', 'Could not update the node.'))) + (ok ? kindNote(res.data?.data) : ''));
    if (ok) onChanged?.();
  });

  const checkNow = () => run('check', async () => {
    const res = await apiClient.get(`/nodes/${node.id}/status`);
    if (res.data?.data) setStatus(res.data.data);
    setResult('check', Boolean(res.data?.success), res.data?.msg || t('nodeStatusCheckDone', 'Status check complete.'));
  });

  const doRestartVpn = () => run('restart', async () => {
    const res = await apiClient.post(`/nodes/${node.id}/restart`);
    const data = res.data || {};
    const msg = data.msg || t('nodeRequestFailed', 'The panel could not reach the node.');
    setResult('restart', Boolean(data.success), data.success && data.data?.openvpn_running === false
      ? `${msg} ${t('nodeOpenVpnStopped', 'The node reports OpenVPN is not running.')}`
      : msg);
    onChanged?.();
  });

  const restartVpn = () => guardActionRestart(t('nodeRestartTitle', 'Restart VPN'), doRestartVpn);

  const doRenewCert = () => run('renewCert', async () => {
    const res = await apiClient.post(`/nodes/${node.id}/renew-cert`);
    const data = res.data || {};
    const msg = data.msg || t('nodeRequestFailed', 'The panel could not reach the node.');
    const expiry = data.data?.server_expiry;
    setResult('renewCert', Boolean(data.success), data.success && expiry
      ? `${msg} (${t('nodeRenewCertExpiry', 'new expiry')}: ${fmtDate(expiry)})`
      : msg);
    onChanged?.();
  });

  const renewCert = () => guardActionRestart(t('nodeRenewCertTitle', 'Renew server certificate'), doRenewCert);

  const repinCert = (expectedFingerprint?: string) => run('repin', async () => {
    const body = expectedFingerprint ? { expected_fingerprint: expectedFingerprint } : {};
    const res = await apiClient.post(`/nodes/${node.id}/repin`, body);
    const data = res.data || {};
    const inner = data.data || {};
    if (inner.confirmation_required) {
      setRepinPrompt({ old: inner.old_fingerprint, new: inner.new_fingerprint });
      setResult('repin', false, data.msg || t('nodeRequestFailed', 'The panel could not reach the node.'));
      return;
    }
    setRepinPrompt(null);
    setResult('repin', Boolean(data.success), data.msg || t('nodeRequestFailed', 'The panel could not reach the node.'));
    if (data.success) { loadStatus(); onChanged?.(); }
  });

  const confirmRepinFingerprint = () => {
    if (!repinPrompt?.new) return;
    repinCert(repinPrompt.new);
  };

  const doUpdateSoftware = () => run('update', async () => {
    const res = await apiClient.post(`/nodes/${node.id}/update`);
    const data = res.data || {};
    setResult('update', Boolean(data.success), data.msg || t('nodeRequestFailed', 'The panel could not reach the node.'));
  });

  const updateSoftware = () => guardActionRestart(t('nodeUpdateTitle', 'Update node software'), doUpdateSoftware);

  const downloadAll = async () => {
    setBusy('download');
    try {
      if (onDownloadAll) {
        await onDownloadAll(node);
        setResult('download', true, t('nodeDownloadStarted', 'Download started.'));
        return;
      }
      const r = await apiClient.get(`/nodes/ovpn-all/${node.id}`, { responseType: 'blob' });
      const blob = new Blob([r.data], { type: 'application/zip' });
      downloadBlob(blob, `${node.name}-all-configs.zip`);
      setResult('download', true, t('nodeDownloadStarted', 'Download started.'));
    } catch (e) {
      setResult('download', false, errorMessageOf(e, t('nodeDownloadFailed', 'Could not download configs.')));
    } finally {
      setBusy('');
    }
  };

  const toggleStatus = () => run('toggle', async () => {
    const next = !enabled;
    const res = await apiClient.put(`/nodes/${node.id}`, {
      name: node.name,
      address: node.address,
      status: next,
    });
    if (res.data?.success) {
      setEnabled(next);
      onChanged?.();
    }
  });

  if (!node) return null;

  const tabs = [
    { id: 'overview', label: t('nodeTabOverview', 'Overview') },
    { id: 'settings', label: t('nodeTabSettings', 'Settings') },
    { id: 'actions', label: t('nodeTabActions', 'Actions') },
    { id: 'logs', label: t('nodeTabLogs', 'Logs') },
  ];

  const info = status?.node_info;
  const supportsLimitPolicy = !info?.version || versionAtLeast(String(info.version), '2.0.19');
  const sessions = status?.session_diagnostics;
  const reachable = status?.reachable;
  const nodeEnabled = node.status === true || node.status === 'active';
  const latency = status?.latency_ms;
  const cpu = info?.cpu_usage;
  const mem = info?.memory_usage;
  const certExpiry = info?.cert_expiry;
  const live = sessions?.live_count ?? (Array.isArray(sessions?.live_sessions) ? sessions.live_sessions.length : 0);
  const liveList = Array.isArray(sessions?.live_sessions) ? sessions.live_sessions : [];

  return (
    <>
      <button type="button" className="node-drawer-backdrop" onClick={onClose} aria-label={t('close', 'Close')} />
      <aside
        ref={drawerRef}
        className="node-drawer"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={`${node.name} — ${t('nodeDetails', 'Node details')}`}
      >
        <div className="node-drawer-head">
          <div className="nd-identity">
            <span className="avatar-xs">{String(node.name || '?').slice(0, 2).toUpperCase()}</span>
            <div>
              <strong>{node.name}</strong>
              <small>{node.address} · {t('port', 'Port')} {node.port}</small>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('nodeClose', 'Close')}><FiX /></button>
        </div>

        <Tabs tabs={tabs} value={tab} onChange={setTab} ariaLabel={t('nodeDetails', 'Node details')} className="nd-tabs" />

        <div className="node-drawer-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'overview' && (
            <div className="nd-stack">
              <div className="nd-grid">
                <div className="nd-cell"><FiActivity /><span>{t('status', 'Status')}</span><b className={reachable === true ? 'ok' : reachable === false ? 'bad' : ''}>{reachable === true ? t('statusOnline', 'Online') : reachable === false ? (nodeEnabled ? t('nodeUnreachable', 'Unreachable') : t('statusOffline', 'Offline')) : t('checking', 'Checking…')}</b></div>
                <div className="nd-cell"><FiZap /><span>{t('nodeVersion', 'Version')}</span><b>{info?.version || '—'}</b></div>
                <div className="nd-cell"><FiCpu /><span>{t('th_cpu', 'CPU%')}</span><b>{Number.isFinite(cpu) ? `${cpu.toFixed(0)}%` : '—'}</b></div>
                <div className="nd-cell"><FiActivity /><span>{t('kv_memory', 'Memory')}</span><b>{Number.isFinite(mem) ? `${mem.toFixed(0)}%` : '—'}</b></div>
                <div className="nd-cell"><FiActivity /><span>{t('avgLatency', 'Avg latency')}</span><b>{Number.isFinite(latency) ? `${latency.toFixed(0)}ms` : '—'}</b></div>
                <div className="nd-cell"><FiGlobe /><span>{t('th_protocol', 'Protocol')}</span><b>{(node.protocol || 'udp').toUpperCase()} · {node.ovpn_port ?? '—'}</b></div>
              </div>

              <div className="nd-live">
                <span className="nd-live-count">{live}</span>
                <span className="nd-live-label">{t('liveSessions', 'Live sessions')}</span>
              </div>

              <TlsChip status={status} t={t} />
              <CertPinSection pin={status?.cert_pin} onRepin={repinCert} onConfirmRepin={confirmRepinFingerprint} repinPrompt={repinPrompt} busy={busy} result={results.repin} />
              {certExpiry && <CertExpiryChip expiry={certExpiry} />}
              {statusState === 'error' && <p className="nd-note">{t('nodeNoStatus', 'No live status yet — check the node.')}</p>}

              {liveList.length > 0 && (
                <div className="nd-list">
                  {liveList.map((s: any, i: number) => (
                    <div key={`${s.common_name || i}-${i}`} className="nd-row">
                      <span className="nd-row-dot" />
                      <span className="nd-row-body">
                        <span className="nd-row-main">
                          <span className="nd-row-name">{sessionName(s)}</span>
                          {sessionPlatform(s) && (
                            <span className="nd-device-chip" title={sessionClient(s) || undefined}>{sessionPlatform(s)}</span>
                          )}
                        </span>
                        <span className="nd-row-sub" title={[sessionID(s), sessionAddress(s), sessionClient(s)].filter(Boolean).join(' · ')}>
                          {[sessionID(s), sessionAddress(s), sessionClient(s)].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="nd-row-meta" title={`↓ ${formatBytes(s.bytes_received || 0)} · ↑ ${formatBytes(s.bytes_sent || 0)}`}>
                        {formatBytes((s.bytes_received || 0) + (s.bytes_sent || 0))}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="nd-actions">
                <Button size="sm" variant="secondary" loading={busy === 'check'} icon={<FiRefreshCw size={12} aria-hidden="true" />} onClick={checkNow}>
                  {t('checkStatus', 'Check Status')}
                </Button>
              </div>
              <ResultLine result={results.check} />
            </div>
          )}

          {tab === 'settings' && (
            <div className="nd-stack">
              {/* 1. Connection & Endpoint Editing */}
              <section className="nd-section">
                <h3 className="nd-section-title">{t('nodeSectionConnection', 'Connection')}</h3>
                <div className="nd-grid-2">
                  <Field label={t('nodeName')}>
                    <input type="text" name="name" value={formData.name} onChange={handleFormChange} />
                  </Field>
                  <Field label={t('th_address')}>
                    <input type="text" name="address" value={formData.address} onChange={handleFormChange} />
                  </Field>
                  <Field label={t('nodePort')}>
                    <input type="number" name="port" value={formData.port} onChange={handleFormChange} min="1" max="65535" />
                  </Field>
                  <Field label={t('tunnelAddress', 'Tunnel address')}>
                    <input type="text" name="tunnel_address" value={formData.tunnel_address} onChange={handleFormChange} placeholder="e.g. 10.8.0.1" />
                  </Field>
                  <Field label={t('th_protocol', 'Protocol')}>
                    <select name="protocol" value={formData.protocol} onChange={handleFormChange}>
                      <option value="udp">UDP</option>
                      <option value="tcp">TCP</option>
                      <option value="both">{t('protocolBoth', 'Both (UDP + TCP)')}</option>
                    </select>
                  </Field>
                  <Field label={t('ovpnPort', 'OpenVPN port')}>
                    <input type="number" name="ovpn_port" value={formData.ovpn_port} onChange={handleFormChange} min="1" max="65535" />
                  </Field>
                </div>

                <h4 className="nd-section-subtitle">{t('nodeSectionSecurity', 'Security')}</h4>

                <Field label={t('key', 'API key')} hint={t('nodeKeyHint', 'Paste the API key from the node installer summary.')}>
                  <input type="text" name="key" value={formData.key} onChange={handleFormChange} placeholder={t('keyKeepExistingHint', 'Leave blank to keep the current key')} autoComplete="off" />
                </Field>

                <Field label={t('certFieldLabel', 'Certificate (PEM)')} hint={t('certFieldHint', 'Paste the full PEM from node install. Used for TLS verification.')}>
                  <textarea name="cert" value={formData.cert} onChange={handleFormChange} rows={3} placeholder={t('certFieldPlaceholder', '-----BEGIN CERTIFICATE-----')} />
                </Field>

                <div className="nd-section-foot">
                  <Button size="sm" variant="primary" loading={busy === 'edit'} disabled={Boolean(busy) && busy !== 'edit'} icon={<FiSave size={12} />} onClick={applyNodeEdit}>
                    {busy === 'edit' ? t('nodeApplying', 'Applying...') : t('updateNodeButton', 'Save changes')}
                  </Button>
                </div>
                <ResultLine result={results.edit} />
              </section>

              {/* 2. OpenVPN tuning */}
              <section className="nd-section">
                <h3 className="nd-section-title">{t('ovpnTuning', 'OpenVPN tuning')}</h3>
                <p className="nd-section-hint">
                  {t('ovpnRestartHint', 'Protocol, port and IPv6 changes restart OpenVPN and reconnect clients; the rest reload without dropping them.')}
                </p>
                <div className="nd-grid-2">
                  <Field label={t('maxClients', 'Max clients')}>
                    <input type="number" min="1" max="10000" value={ovpn.MaxClients}
                      onChange={(e) => setOvpnField('MaxClients', e.target.value)} />
                  </Field>
                  <Field label={t('keepalivePing', 'Keepalive ping (s)')}>
                    <input type="number" min="5" max="300" value={ovpn.KeepalivePing}
                      onChange={(e) => setOvpnField('KeepalivePing', e.target.value)} />
                  </Field>
                  <Field label={t('keepaliveTimeout', 'Keepalive timeout (s)')}>
                    <input type="number" min="30" max="900" value={ovpn.KeepaliveTimeout}
                      onChange={(e) => setOvpnField('KeepaliveTimeout', e.target.value)} />
                  </Field>
                  <Field label={t('mssfix', 'MSS fix (0 = auto)')} hint={t('mssfixHint', 'Lower values help on PPPoE and mobile links; 0 lets OpenVPN choose.')}>
                    <input type="number" min="0" max="1450" value={ovpn.Mssfix}
                      onChange={(e) => setOvpnField('Mssfix', e.target.value)} />
                  </Field>
                  <Field
                    label={t('limitPolicy', 'At the device limit')}
                    hint={!supportsLimitPolicy
                      ? t('limitPolicyNeedsNode', 'Update the node to 2.0.19 or newer to use this.')
                      : t('limitPolicyHint', 'Reserve allows one temporary session for a reconnect. Strict refuses. Takeover replaces one existing session and admits the new one.')}
                  >
                    <select value={ovpn.LimitPolicy} disabled={!supportsLimitPolicy} onChange={(e) => setOvpnField('LimitPolicy', e.target.value)}>
                      <option value="reserve">{t('limitPolicyReserve', 'Reserve one reconnect slot (recommended)')}</option>
                      <option value="strict">{t('limitPolicyStrict', 'Strict: refuse at the limit')}</option>
                      <option value="takeover">{t('limitPolicyTakeover', 'Takeover: replace one session')}</option>
                    </select>
                  </Field>
                  <Field label={t('tlsMin', 'Minimum TLS version')}>
                    <select value={ovpn.TlsMin} onChange={(e) => setOvpnField('TlsMin', e.target.value)}>
                      <option value="1.3">TLS 1.3</option>
                      <option value="1.2">{t('tls12Compat', 'TLS 1.2 (older clients)')}</option>
                    </select>
                  </Field>
                  <Field label={t('cipherFirst', 'Preferred cipher')}>
                    <select value={ovpn.CipherFirst} onChange={(e) => setOvpnField('CipherFirst', e.target.value)}>
                      <option value="aes-128-gcm">AES-128-GCM</option>
                      <option value="aes-256-gcm">AES-256-GCM</option>
                      <option value="chacha20-poly1305">CHACHA20-POLY1305</option>
                    </select>
                  </Field>
                  <Field label={t('ovpnVerb', 'Log verbosity')}>
                    <select value={ovpn.Verb} onChange={(e) => setOvpnField('Verb', e.target.value)}>
                      <option value="1">1</option>
                      <option value="3">3</option>
                      <option value="4">4</option>
                    </select>
                  </Field>
                </div>
                <div className="nd-checks">
                  <label className="nd-check">
                    <input type="checkbox" checked={ovpn.RedirectGateway}
                      onChange={(e) => setOvpnField('RedirectGateway', e.target.checked)} />
                    <span>{t('redirectGateway', 'Route all client traffic through the VPN')}</span>
                  </label>
                  <label className="nd-check">
                    <input type="checkbox" checked={ovpn.BlockOutsideDns}
                      onChange={(e) => setOvpnField('BlockOutsideDns', e.target.checked)} />
                    <span>{t('blockOutsideDns', 'Block DNS outside the tunnel (Windows)')}</span>
                  </label>
                  <label className="nd-check">
                    <input type="checkbox" checked={ovpn.ClientToClient}
                      onChange={(e) => setOvpnField('ClientToClient', e.target.checked)} />
                    <span>{t('clientToClient', 'Allow clients to reach each other')}</span>
                  </label>
                </div>
                <div className="nd-section-foot">
                  <Button size="sm" variant="primary" loading={busy === 'tuning'} disabled={Boolean(busy) && busy !== 'tuning'} icon={<FiSave size={12} />} onClick={applyTuning}>
                    {busy === 'tuning' ? t('nodeApplying', 'Applying...') : t('saveTuning', 'Save tuning')}
                  </Button>
                </div>
                <ResultLine result={results.tuning} />
              </section>

              {/* 3. Extra Ports with Persistent Save */}
              <section className="nd-section">
                <h3 className="nd-section-title">{t('nodePortsTitle', 'Extra ports')}</h3>
                <p className="nd-section-hint">{t('nodePortsHint', 'Extra ports the node opens for the VPN, like 443,8443. Leave empty to close them again.')}</p>
                <Field label={t('nodePortsTitle', 'Extra ports')}>
                  <input type="text" value={extraPorts} onChange={(e) => setExtraPorts(e.target.value)} placeholder="443,8443" disabled={busy === 'ports'} />
                </Field>
                <div className="nd-section-foot">
                  <Button size="sm" variant="primary" loading={busy === 'ports'} disabled={Boolean(busy) && busy !== 'ports'} onClick={applyPorts}>
                    {busy === 'ports' ? t('nodeApplying', 'Applying...') : t('nodeApply', 'Apply')}
                  </Button>
                </div>
                <ResultLine result={results.ports} />
              </section>

              {/* 3. DNS Servers */}
              <section className="nd-section">
                <h3 className="nd-section-title">{t('nodeDnsTitle', 'DNS servers')}</h3>
                <p className="nd-section-hint">{t('nodeDnsHint', 'DNS servers pushed to VPN clients. Leave a box empty to keep the current value.')}</p>
                <div className="nd-grid-2">
                  <Field label={t('nodeDns1', 'Primary DNS')}>
                    <input type="text" value={dns1} onChange={(e) => setDns1(e.target.value)} placeholder={effective?.dns1 || '1.1.1.1'} disabled={busy === 'dns'} />
                  </Field>
                  <Field label={t('nodeDns2', 'Secondary DNS')}>
                    <input type="text" value={dns2} onChange={(e) => setDns2(e.target.value)} placeholder={effective?.dns2 || '1.0.0.1'} disabled={busy === 'dns'} />
                  </Field>
                </div>
                <div className="nd-section-foot">
                  <Button size="sm" variant="primary" loading={busy === 'dns'} disabled={Boolean(busy) && busy !== 'dns'} onClick={applyDns}>
                    {busy === 'dns' ? t('nodeApplying', 'Applying...') : t('nodeApply', 'Apply')}
                  </Button>
                </div>
                <ResultLine result={results.dns} />
              </section>

              {/* 4. IPv6 */}
              <section className="nd-section">
                <h3 className="nd-section-title">{t('nodeIpv6Title', 'IPv6')}</h3>
                <label className="nd-check">
                  <input type="checkbox" checked={ipv6On} onChange={(e) => setIpv6On(e.target.checked)} disabled={busy === 'ipv6'} />
                  <span>{t('nodeIpv6Enable', 'Enable IPv6 pool')}</span>
                </label>
                <Field label={t('nodeIpv6Prefix', 'IPv6 prefix')} hint={t('nodeIpv6PrefixHint', 'Example: fd42::/64')}>
                  <input type="text" value={ipv6Prefix} onChange={(e) => setIpv6Prefix(e.target.value)} placeholder="fd42::/64" disabled={busy === 'ipv6'} />
                </Field>
                {effective && (
                  <p className="nd-section-hint">
                    {effective.enable_ipv6
                      ? t('nodeIpv6CurrentOn', 'Currently enabled ({{prefix}}).', { prefix: effective.ipv6_prefix || '—' })
                      : t('nodeIpv6CurrentOff', 'Currently disabled.')}
                  </p>
                )}
                <div className="nd-section-foot">
                  <Button size="sm" variant="primary" loading={busy === 'ipv6'} disabled={Boolean(busy) && busy !== 'ipv6'} onClick={applyIpv6}>
                    {busy === 'ipv6' ? t('nodeApplying', 'Applying...') : t('nodeApply', 'Apply')}
                  </Button>
                </div>
                <ResultLine result={results.ipv6} />
              </section>
            </div>
          )}

          {tab === 'actions' && (
            <div className="nd-stack">
              <section className="nd-action">
                <div className="nd-action-text">
                  <h3>{t('nodeRestartTitle', 'Restart VPN')}</h3>
                  <p>{t('nodeRestartHint', 'Restarts OpenVPN on the node. Connected users drop and reconnect.')}</p>
                </div>
                <Button
                  size="sm" variant="secondary" loading={busy === 'restart'}
                  disabled={Boolean(busy) && busy !== 'restart'}
                  icon={<FiRefreshCw size={12} aria-hidden="true" />} onClick={restartVpn}
                >
                  {t('nodeRestartButton', 'Restart VPN')}
                </Button>
                <ResultLine result={results.restart} />
              </section>

              <section className="nd-action">
                <div className="nd-action-text">
                  <h3>{t('nodeRenewCertTitle', 'Renew server certificate')}</h3>
                  <p>{t('nodeRenewCertHint', 'Issues a fresh OpenVPN server certificate and restarts OpenVPN. Clients reconnect automatically; use it when the certificate is near expiry.')}</p>
                </div>
                <Button
                  size="sm" variant="secondary" loading={busy === 'renewCert'}
                  disabled={Boolean(busy) && busy !== 'renewCert'}
                  icon={<FiRefreshCw size={12} aria-hidden="true" />} onClick={renewCert}
                >
                  {t('nodeRenewCertButton', 'Renew certificate')}
                </Button>
                <ResultLine result={results.renewCert} />
              </section>

              <section className="nd-action">
                <div className="nd-action-text">
                  <h3>{t('nodeUpdateTitle', 'Update node software')}</h3>
                  <p>{t('nodeUpdateHint', 'Asks the node to update itself.')}</p>
                </div>
                <Button
                  size="sm" variant="secondary" loading={busy === 'update'}
                  disabled={Boolean(busy) && busy !== 'update'}
                  icon={<FiDownload size={12} aria-hidden="true" />} onClick={updateSoftware}
                >
                  {t('nodeUpdateButton', 'Update node')}
                </Button>
                <ResultLine result={results.update} />
              </section>

              <section className="nd-action">
                <div className="nd-action-text">
                  <h3>{t('nodeDownloadTitle', 'Download all configs')}</h3>
                  <p>{t('nodeDownloadHint', 'Download every OpenVPN profile from this node as a ZIP file.')}</p>
                </div>
                <Button
                  size="sm" variant="secondary" loading={busy === 'download'}
                  disabled={Boolean(busy) && busy !== 'download'}
                  icon={<FiDownload size={12} aria-hidden="true" />} onClick={downloadAll}
                >
                  {t('downloadAll', 'Download all')}
                </Button>
                <ResultLine result={results.download} />
              </section>

              <section className="nd-action">
                <div className="nd-action-text">
                  <h3>{t('nodeToggleTitle', 'Enable or disable')}</h3>
                  <p>{t('nodeToggleHint', 'A disabled node stays in the panel but is no longer used for new users.')}</p>
                </div>
                <Button
                  size="sm" variant="secondary" loading={busy === 'toggle'}
                  disabled={Boolean(busy) && busy !== 'toggle'}
                  icon={<FiPower size={12} aria-hidden="true" />} onClick={toggleStatus}
                >
                  {enabled ? t('disableUser', 'Disable') : t('enableUser', 'Enable')}
                </Button>
                <ResultLine result={results.toggle} />
              </section>

              <section className="nd-action nd-action--danger">
                <div className="nd-action-text">
                  <h3>{t('deleteNode', 'Delete node')}</h3>
                  <p>{t('deleteNodeHint', 'Removes the node and its users from the panel. This cannot be undone.')}</p>
                </div>
                <Button
                  size="sm" variant="danger" icon={<FiTrash2 size={12} aria-hidden="true" />}
                  onClick={() => onDelete?.(node)}
                >
                  {t('deleteButton', 'Delete')}
                </Button>
              </section>
            </div>
          )}

          {tab === 'logs' && <NodeLogsTab nodeId={node.id} />}
        </div>
      </aside>
      <ConfirmModal
        open={Boolean(restartConfirm)}
        onClose={() => setRestartConfirm(null)}
        onConfirm={async () => {
          const fn = restartConfirm?.run;
          setRestartConfirm(null);
          if (fn) await fn();
        }}
        title={restartConfirm?.title}
        message={restartConfirm?.message}
        confirmLabel={t('restartAndContinue', 'Restart and continue')}
      />
    </>
  );
};

const ResultLine = ({ result }: { result?: any }) => {
  if (!result?.text) return null;
  return (
    <p className={`nd-result${result.ok ? ' is-ok' : ' is-error'}`} role={result.ok ? 'status' : 'alert'}>
      {result.ok && <FiCheck size={12} aria-hidden="true" />}
      {result.text}
    </p>
  );
};

const NodeLogsTab = ({ nodeId }: { nodeId?: any }) => {
  const { t } = useTranslation();
  const [level, setLevel] = useState('WARNING');
  const [logs, setLogs] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (lv: any) => {
    setLoading(true);
    setLogs(null);
    try {
      const r = await apiClient.get(`/nodes/${nodeId}/logs`, { params: { level: lv, limit: 100 } });
      const data = r.data?.data || {};
      setLogs({
        records: Array.isArray(data.records) ? data.records : [],
        lastError: data.last_error || null,
        errors1h: data.errors_1h || 0,
      });
    } catch {
      setLogs({ records: [], lastError: null, failed: true });
    } finally {
      setLoading(false);
    }
  }, [nodeId]);

  useEffect(() => { load(level); }, [load, level]);

  const levels = ['DEBUG', 'INFO', 'WARNING', 'ERROR'];

  return (
    <div className="nd-stack">
      <div className="nd-logbar">
        <div className="nd-levels" role="group" aria-label={t('logLevel', 'Level')}>
          {levels.map((lv) => (
            <button
              key={lv}
              type="button"
              className={`nd-level${level === lv ? ' is-active' : ''}`}
              aria-pressed={level === lv}
              onClick={() => setLevel(lv)}
            >
              {lv}
            </button>
          ))}
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon={<FiRefreshCw size={12} aria-hidden="true" />}
          onClick={() => load(level)}
          aria-label={t('refreshLogs', 'Refresh')}
          title={t('refreshLogs', 'Refresh')}
        >
          <span className="nd-refresh-label">{t('refreshLogs', 'Refresh')}</span>
        </Button>
      </div>

      {logs?.errors1h > 0 && (
        <div className="nd-logwarn" role="status">
          <FiAlertTriangle size={14} aria-hidden="true" />
          {t('nodeErrorsLastHour', '{{count}} errors in the last hour', { count: logs.errors1h })}
        </div>
      )}

      {logs?.lastError && (
        <div className="nd-logerror" role="alert">{logs.lastError}</div>
      )}

      {loading && logs === null ? (
        <div className="nd-empty">{t('loading', 'Loading…')}</div>
      ) : logs?.failed ? (
        <div className="nd-empty">{t('nodeLogsFailed', 'Could not load node logs.')}</div>
      ) : logs?.records?.length ? (
        <div className="nd-loglist" tabIndex={0} role="region" aria-label={t('nodeTabLogs', 'Logs')}>
          {logs.records.slice().reverse().map((r: any, i: number) => (
            <div key={i} className={`nd-log nd-log--${(r.level || '').toLowerCase()}`}>
              <span className="nd-log-time" title={r.time || undefined}>{r.time?.slice(11, 19) || '—'}</span>
              <span className={`nd-log-level is-${(r.level || '').toLowerCase()}`}>{r.level || '—'}</span>
              <span className="nd-log-msg">
                {r.message}
                {r.where ? <span className="nd-log-where"> ({r.where})</span> : null}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="nd-empty">
          <FiInfo size={18} aria-hidden="true" />
          <span>{t('nodeLogsEmpty', 'No log records at this level.')}</span>
        </div>
      )}
    </div>
  );
};

const TlsChip = ({ status, t }: { status?: any; t?: any }) => {
  const pin = status?.cert_pin;
  const verified = status?.tls_verified;
  const mode = status?.tls_mode;
  if (!status) return null;

  let label = t('tlsVerified', 'Encrypted');
  let tone = 'is-ok';
  if (mode === 'plain') {
    label = t('tlsPlain', 'Plain HTTP');
    tone = 'is-critical';
  } else if (!verified || mode === 'unverified-self-signed') {
    label = t('tlsSelfSigned', 'Self-signed');
    tone = 'is-soon';
  } else if (pin?.pinned && !pin.match) {
    label = t('nodeTlsPinMismatch', 'Does not match the live certificate');
    tone = 'is-critical';
  }

  return (
    <div className={`nd-cert ${tone}`}>
      <FiShield size={14} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
};

const CertPinSection = ({ pin, onRepin, onConfirmRepin, repinPrompt, busy, result }: { pin?: any; onRepin?: any; onConfirmRepin?: any; repinPrompt?: any; busy?: any; result?: any }) => {
  const { t } = useTranslation();
  if (!pin?.pinned) return null;

  const expiry = pin.expiry ? new Date(pin.expiry).toLocaleDateString() : '—';
  const match = pin.match;

  return (
    <section className="nd-pin">
      <div className="nd-pin-head">
        <span className="nd-pin-title">{t('nodeTlsPinTitle', 'TLS certificate pin')}</span>
        <span className={`nd-pin-chip ${match ? 'is-ok' : 'is-mismatch'}`}>
          {match ? t('nodeTlsPinMatch', 'Matches the live certificate') : t('nodeTlsPinMismatch', 'Does not match the live certificate')}
        </span>
      </div>
      <dl className="nd-pin-meta">
        <div><dt>{t('nodeTlsPinIssuer', 'Issuer')}</dt><dd>{pin.issuer || '—'}</dd></div>
        <div><dt>{t('nodeTlsPinExpiry', 'Expires')}</dt><dd>{expiry}</dd></div>
      </dl>
      <div className="nd-pin-foot">
        <Button size="sm" variant="secondary" loading={busy === 'repin'} disabled={Boolean(busy) && busy !== 'repin'} icon={<FiRefreshCw size={12} aria-hidden="true" />} onClick={onRepin}>
          {t('nodeRepinButton', 'Re-pin from current cert')}
        </Button>
      </div>
      {repinPrompt && (
        <div className="nd-pin-prompt" role="status">
          <p>{t('nodeRepinFingerprintPrompt', 'Compare the old and new certificate fingerprints, then confirm:')}</p>
          <dl className="nd-pin-meta">
            <div><dt>{t('nodeRepinOldFingerprint', 'Old')}</dt><dd><code>{repinPrompt.old}</code></dd></div>
            <div><dt>{t('nodeRepinNewFingerprint', 'New')}</dt><dd><code>{repinPrompt.new}</code></dd></div>
          </dl>
          <Button size="sm" variant="secondary" loading={busy === 'repin'} onClick={onConfirmRepin}>
            {t('nodeConfirmRepinFingerprint', 'I verified these fingerprints')}
          </Button>
        </div>
      )}
      <ResultLine result={result} />
    </section>
  );
};

const CertExpiryChip = ({ expiry }: { expiry?: any }) => {
  const { t } = useTranslation();
  if (!expiry) return null;
  const now = new Date();
  const exp = new Date(expiry);
  if (Number.isNaN(exp.getTime())) return null;
  const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) {
    return <div className="nd-cert is-expired">{t('certExpired', 'TLS certificate expired')}</div>;
  }
  if (diffDays <= 30) {
    return <div className="nd-cert is-soon">{t('certDaysLeft', 'TLS certificate expires in {{days}} days', { days: diffDays })}</div>;
  }
  return <div className="nd-cert is-ok">{t('certValidDays', 'TLS certificate valid — {{days}} days left', { days: diffDays })}</div>;
};

export default NodeDrawer;