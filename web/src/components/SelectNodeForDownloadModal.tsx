import { useState, useEffect } from 'react';
import apiClient from '../services/api';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { Badge, Button } from './ui';
import { FiServer, FiDownload, FiCheck } from 'react-icons/fi';
import './SelectNodeForDownloadModal.css';
import { userIdentifierSegment } from '../utils/userIdentifier';
import { downloadBlob } from '../utils/downloadBlob';

const SelectNodeForDownloadModal = ({ user, isOpen, onClose }: { user?: any; isOpen?: any; onClose?: any }) => {
  const [nodes, setNodes] = useState<any[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [isLoadingNodes, setIsLoadingNodes] = useState(true);
  const [isDownloading, setIsDownloading] = useState(false);
  const [error, setError] = useState('');
  const { t } = useTranslation();

  const nodeIsActive = (node: any) => node.status === true || node.status === 'active';

  const decodeArrayBuffer = (data: any) => {
    try {
      return new TextDecoder('utf-8').decode(new Uint8Array(data));
    } catch {
      return '';
    }
  };

  const looksLikeOpenVpnConfig = (text: any) => {
    const trimmed = text.trimStart();
    return (
      trimmed.startsWith('client') ||
      trimmed.includes('\nclient\n') ||
      (trimmed.includes('<ca>') && trimmed.includes('</ca>')) ||
      trimmed.includes('remote ')
    );
  };

  useEffect(() => {
    const fetchNodes = async () => {
      setIsLoadingNodes(true);
      setError('');
      try {
        const response = await apiClient.get('/nodes/');
        if (response.data.success && response.data.data) {
          const available = response.data.data.filter(nodeIsActive);
          setNodes(available);
          if (available.length > 0) setSelectedNodeId(String(available[0].id));
        } else {
          setNodes([]);
        }
      } catch {
        setError(t('noNodesAvailable', 'Failed to load available nodes.'));
      } finally {
        setIsLoadingNodes(false);
      }
    };
    if (isOpen) fetchNodes();
  }, [isOpen, t]);

  const handleDownload = async (e: any) => {
    e.preventDefault();
    setError('');
    setIsDownloading(true);
    try {
      if (!selectedNodeId) throw new Error(t('noNodeSelected', 'No node selected for download.'));
      const selectedNode = nodes.find((n: any) => String(n.id) === String(selectedNodeId));
      if (!selectedNode) throw new Error(t('noNodeSelected', 'Selected node not found.'));
      const downloadUrl = `/nodes/ovpn/${userIdentifierSegment(user)}/${selectedNode.id}`;
      const downloadFileName = `${user.name}-${selectedNode.name}.ovpn`;
      const response = await apiClient.get(downloadUrl, {
        responseType: 'arraybuffer',
        headers: { Accept: 'application/x-openvpn-profile,text/plain,*/*' },
        validateStatus: () => true,
      });
      const contentType = ((response.headers as Record<string, string>)['content-type'] || '').toLowerCase();
      const text = decodeArrayBuffer(response.data);
      const startsWithHtml = text.trimStart().toLowerCase().startsWith('<!doctype html') || text.trimStart().toLowerCase().startsWith('<html');
      if (response.status < 200 || response.status >= 300) {
        if (contentType.includes('application/json')) {
          try {
            const errorData = JSON.parse(text);
            throw new Error(errorData.detail || errorData.msg || t('downloadFailedHttp', 'Download failed with HTTP {{status}}.', { status: response.status }));
          } catch {
            throw new Error(t('downloadFailedHttp', 'Download failed with HTTP {{status}}.', { status: response.status }));
          }
        }
        throw new Error(text.slice(0, 300) || t('downloadFailedHttp', 'Download failed with HTTP {{status}}.', { status: response.status }));
      }
      if (contentType.includes('application/json')) {
        try {
          const errorData = JSON.parse(text);
          const friendly = new Error(errorData.detail || errorData.msg || t('downloadJsonInstead', 'Server returned JSON instead of an OVPN profile.'));
          (friendly as any).isFriendly = true;
          throw friendly;
        } catch (jsonError: any) {
          if (jsonError?.isFriendly) throw jsonError;
          throw new Error(t('downloadJsonInstead', 'Server returned JSON instead of an OVPN profile.'), { cause: jsonError });
        }
      }
      if (contentType.includes('text/html') || startsWithHtml || !looksLikeOpenVpnConfig(text)) {
        throw new Error(t('ovpnInvalid', 'Panel received HTML or invalid content instead of an OpenVPN profile. Check panel URLPATH/API build and node selection.'));
      }
      const blob = new Blob([response.data], { type: 'application/x-openvpn-profile' });
      downloadBlob(blob, downloadFileName);
      onClose();
    } catch (err: any) {
      setError(err.message || t('nodeExportFailed', 'Could not download the configs.'));
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`${t('downloadConfig', 'Get Config')} — ${user?.name || ''}`} size="medium">
      <div className="np-page" aria-busy={isLoadingNodes}>
        <p className="np-hint">{t('downloadSourceHint', 'Choose a node to pull the OpenVPN profile from.')}</p>

        {isLoadingNodes ? (
          <div className="np-state" role="status">{t('loadingNodesDots', 'Loading nodes...')}</div>
        ) : nodes.length === 0 ? (
          <div className="np-state">{t('noNodesAvailable', 'No active nodes available for download.')}</div>
        ) : (
          <div className="np-list">
            {nodes.map((node) => {
              const active = String(selectedNodeId) === String(node.id);
              return (
                <button
                  type="button"
                  key={node.id}
                  className={`np-item${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedNodeId(String(node.id))}
                  disabled={isDownloading}
                  aria-pressed={active}
                >
                  <span className="np-icon"><FiServer aria-hidden="true" /></span>
                  <span className="np-body">
                    <span className="np-name">{node.name}</span>
                    <span className="np-addr">{node.address} · {t('port', 'Port')} {node.ovpn_port || 1194}</span>
                  </span>
                  <Badge tone="neutral">{(node.protocol || 'udp').toUpperCase()} · {node.ovpn_port ?? '—'}</Badge>
                  {active && <span className="np-check"><FiCheck aria-hidden="true" /></span>}
                </button>
              );
            })}
          </div>
        )}

        {error && <p className="np-error" role="alert">{error}</p>}

        <div className="np-actions">
          <Button variant="ghost" onClick={onClose}>{t('cancelButton')}</Button>
          <Button
            variant="primary"
            icon={<FiDownload size={14} aria-hidden="true" />}
            loading={isDownloading}
            disabled={isLoadingNodes || nodes.length === 0}
            onClick={handleDownload}
          >
            {t('downloadButton', 'Download')}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default SelectNodeForDownloadModal;
