// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import apiClient from '../services/api';
import { Badge, Button, Card, ErrorState, PanelSkeleton, PageHeader } from '../components/ui';
import { copyText } from '../utils/clipboard';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  FiCheck, FiCompass, FiCopy, FiDownload,
  FiExternalLink, FiRefreshCw, FiServer, FiUser, FiX,
} from 'react-icons/fi';
import './SetupWizard.css';

const DISMISS_KEY = 'ovmanager-setup-dismissed';
const CONFIG_DONE_KEY = 'ovmanager-setup-config-done';
const NODE_INSTALL_CMD = 'bash <(curl -sSL https://raw.githubusercontent.com/anonysec/OVNode/main/install.sh)';

const SetupWizard = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const { userRole } = useAuth();
  const isAdmin = Boolean(userRole);
  const [setup, setSetup] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [configDone, setConfigDone] = useState(() => { try { return localStorage.getItem(CONFIG_DONE_KEY) === '1'; } catch { return false; } });

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const res = await apiClient.get('/health/setup');
      setSetup(res.data || null);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const nodeDone = !!setup?.has_active_node;
  const nodePartial = !nodeDone && !!setup?.has_node;
  const userDone = !!setup?.has_user;

  const doneCount = useMemo(
    () => [nodeDone, userDone, configDone].filter(Boolean).length,
    [nodeDone, userDone, configDone],
  );
  const allDone = doneCount === 3;

  const copyCommand = async () => {
    const ok = await copyText(NODE_INSTALL_CMD);
    if (ok) {
      setCopied(true);
      addToast(t('copied', 'Copied!'), 'success');
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const markConfigDone = () => {
    try { localStorage.setItem(CONFIG_DONE_KEY, '1'); } catch { /* blocked storage */ }
    setConfigDone(true);
  };

  const skip = () => {
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* blocked storage */ }
    addToast(t('setupSkipped', 'Setup wizard hidden. Open /setup any time to return.'), 'info');
    navigate('/');
  };

  useEffect(() => {
    if (loading || !allDone) return undefined;
    const id = setTimeout(() => {
      try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* blocked storage */ }
      addToast(t('setupComplete', 'Setup complete — your panel is ready.'), 'success');
      navigate('/');
    }, 2500);
    return () => clearTimeout(id);
  }, [loading, allDone, addToast, navigate, t]);

  if (loading && !setup) {
    return (
      <div className="setup-page">
        <PanelSkeleton lines={6} label={t('loading', 'Loading…')} />
      </div>
    );
  }

  if (error && !setup) {
    return (
      <div className="setup-page">
        <ErrorState
          title={t('setupLoadError', 'Could not check setup progress')}
          message={t('setupLoadErrorDetail', 'The panel could not read its own counters. Try again in a moment.')}
          onRetry={load}
          retryLabel={t('retry', 'Retry')}
        />
      </div>
    );
  }

  const steps = [
    {
      id: 'node',
      icon: FiServer,
      title: t('setupStepNode', 'Install a node'),
      desc: t('setupStepNodeDesc', 'Nodes are the servers users actually connect to. Add this server, or connect a remote one.'),
      done: nodeDone,
      partial: nodePartial,
      content: isAdmin ? (
        <>
          <div className="setup-command">
            <code>{NODE_INSTALL_CMD}</code>
            <button
              type="button"
              className="setup-copy"
              onClick={copyCommand}
              aria-label={t('setupCopyCommand', 'Copy command')}
              title={copied ? t('copied', 'Copied!') : t('setupCopyCommand', 'Copy command')}
            >
              {copied ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}
            </button>
          </div>
          <p className="setup-hint">
            {t('setupSameServerHint', 'Same server as OVManager? Run the command above here too. The OVNode installer prints the API key and the TLS certificate separately on its Ready card — paste both into Nodes → Add Node.')}
          </p>
          <div className="setup-actions">
            <Button variant="primary" size="sm" icon={<FiExternalLink size={14} aria-hidden="true" />} onClick={() => navigate('/nodes')}>
              {t('setupOpenNodes', 'Open Nodes')}
            </Button>
            {!nodeDone && (
              <Button variant="ghost" size="sm" icon={<FiRefreshCw size={14} aria-hidden="true" />} onClick={load}>
                {t('setupRefresh', 'Refresh checks')}
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className="setup-actions">
          <p className="setup-hint">
            {t('setupNodeOwnerOnly', 'Only a panel administrator can add nodes. Ask an administrator to connect one, then press Refresh.')}
          </p>
          <Button variant="ghost" size="sm" icon={<FiRefreshCw size={14} aria-hidden="true" />} onClick={load}>
            {t('setupRefresh', 'Refresh checks')}
          </Button>
        </div>
      ),
    },
    {
      id: 'user',
      icon: FiUser,
      title: t('setupStepUser', 'Create a user'),
      desc: t('setupStepUserDesc', 'A user gets a personal config they import into the OpenVPN app. Expiry and traffic limits live here.'),
      done: userDone,
      content: (
        <>
          {userDone && setup?.user_count > 0 && (
            <p className="setup-hint">
              {t('setupUserCount', '{{count}} user(s) already exist.', { count: setup.user_count })}
            </p>
          )}
          <div className="setup-actions">
            <Button variant="primary" size="sm" icon={<FiExternalLink size={14} aria-hidden="true" />} onClick={() => navigate('/users')}>
              {t('setupOpenUsers', 'Open Users')}
            </Button>
            {!userDone && (
              <Button variant="ghost" size="sm" icon={<FiRefreshCw size={14} aria-hidden="true" />} onClick={load}>
                {t('setupRefresh', 'Refresh checks')}
              </Button>
            )}
          </div>
        </>
      ),
    },
    {
      id: 'config',
      icon: FiDownload,
      title: t('setupStepConfig', 'Download a config'),
      desc: t('setupStepConfigDesc', 'In Users, press the download icon on the user row, pick a node, and save the .ovpn file. Import it into any OpenVPN client — that is the whole connection flow.'),
      done: configDone,
      content: (
        <div className="setup-actions">
          <Button variant="secondary" size="sm" icon={<FiExternalLink size={14} aria-hidden="true" />} onClick={() => navigate('/users')}>
            {t('setupOpenUsers', 'Open Users')}
          </Button>
          {!configDone && (
            <Button variant="ghost" size="sm" icon={<FiCheck size={14} aria-hidden="true" />} onClick={markConfigDone}>
              {t('setupMarkDone', 'Mark as done')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="setup-page">
      <PageHeader
        title={t('setupTitle', 'Setup wizard')}
        icon={<FiCompass aria-hidden="true" />}
        subtitle={t('setupSubtitle', 'Three quick steps to get your panel ready for real users.')}
        meta={(
          <span className="setup-progress" aria-live="polite">
            <span className="setup-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={doneCount}>
              <span className="setup-progress-fill" style={{ width: `${(doneCount / 3) * 100}%` }} />
            </span>
            <span>{t('setupProgress', '{{done}} of 3 done', { done: doneCount })}</span>
          </span>
        )}
      />

      {allDone && (
        <Card tone="success" className="setup-alldone">
          <strong>{t('setupAllDone', 'All set! Your panel is ready.')}</strong>
          <p>{t('setupAllDoneBody', 'Node, user and config are in place. You can close this page.')}</p>
        </Card>
      )}

      <ol className="setup-steps">
        {steps.map((step, index) => {
          const Icon = step.icon;
          return (
            <li
              key={step.id}
              className={[
                'setup-step',
                step.done ? 'is-done' : '',
                step.partial ? 'is-partial' : '',
              ].filter(Boolean).join(' ')}
            >
              <span className="setup-step-marker" aria-hidden="true">
                {step.done ? <FiCheck /> : <span>{index + 1}</span>}
              </span>
              <div className="setup-step-body">
                <div className="setup-step-head">
                  <h2 className="setup-step-title">
                    <Icon size={16} aria-hidden="true" /> {step.title}
                  </h2>
                  {step.done ? (
                    <Badge tone="success" dot>{t('setupDone', 'Done')}</Badge>
                  ) : step.partial ? (
                    <Badge tone="warning" dot>{t('setupInProgress', 'Almost there')}</Badge>
                  ) : (
                    <Badge tone="neutral">{t('setupTodo', 'To do')}</Badge>
                  )}
                </div>
                <p className="setup-step-desc">{step.desc}</p>
                {step.partial && (
                  <p className="setup-hint">
                    {t('setupNodeInactive', 'A node was added but is not answering yet. Open Nodes and test the connection.')}
                  </p>
                )}
                {step.content}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="setup-footer">
        <Button variant="ghost" size="sm" icon={<FiX size={14} aria-hidden="true" />} onClick={skip}>
          {t('setupSkip', 'Skip for now')}
        </Button>
        <p className="setup-footer-note">
          {t('setupSkipNote', 'Skipping hides the reminder on Home. The wizard stays available at /setup.')}
        </p>
      </div>
    </div>
  );
};

export default SetupWizard;
