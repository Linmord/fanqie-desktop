import { useCallback, useEffect, useState } from 'react';
import { Modal } from 'antd';
import {
  ApiOutlined,
  ArrowUpOutlined,
  CheckCircleOutlined,
  CloseOutlined,
  CloudDownloadOutlined,
  CloudSyncOutlined,
  ExclamationCircleOutlined,
  GithubOutlined,
  MessageOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  TagOutlined,
} from '@ant-design/icons';
import logo from '@/assets/logo.png';
import * as api from '@/services/api';
import { checkUpdateShared, peekUpdateCache } from '@/services/updateCheck';
import { humanizeError } from '@/utils/toast';
import type { UpdateInfo } from '@/types';

const REPO = 'https://github.com/Linmord/fanqie-desktop';
const GATEWAY_REPO = 'https://github.com/Linmord/fanqie-go';
const ISSUES_URL = `${REPO}/issues`;
const RELEASES_URL = `${REPO}/releases`;

const references = [
  {
    name: 'Jees996/fanqie-novel-downloader',
    url: 'https://github.com/Jees996/fanqie-novel-downloader',
    note: 'App 接口签名与正文解密',
  },
  {
    name: 'naiyQAQ/fanqie-assistant',
    url: 'https://github.com/naiyQAQ/fanqie-assistant',
    note: '上游参考的加解密实现',
  },
  {
    name: 'MoYiC6/fanqie-desktop',
    url: 'https://github.com/MoYiC6/fanqie-desktop',
    note: 'Tauri 上游项目',
  },
  {
    name: 'FFmpeg + x264 (WASM)',
    url: 'https://ffmpeg.org/',
    note: '短剧 VVC / HEVC 转 H.264（LGPL / GPL）',
  },
];

interface Props {
  open: boolean;
  onClose: () => void;
}

type UpdateState = 'checking' | 'error' | 'update' | 'latest' | 'idle';

function updateCopy(state: UpdateState, info: UpdateInfo | null, error: string) {
  if (state === 'checking') {
    return { title: '正在检查更新…', detail: '正在连接 GitHub 发布页，请稍候' };
  }
  if (state === 'error') {
    return { title: '检查更新失败', detail: error || '请稍后再试' };
  }
  if (state === 'update' && info) {
    return {
      title: `发现新版本 v${info.latest}`,
      detail: `当前版本 v${info.current}，可前往发布页下载安装`,
    };
  }
  if (state === 'latest' && info) {
    return { title: '已是最新版本', detail: `当前版本 v${info.current}` };
  }
  return { title: '检查更新', detail: '查看是否有新的发布版本' };
}

function updateIcon(state: UpdateState) {
  if (state === 'checking') return <SyncOutlined spin />;
  if (state === 'error') return <ExclamationCircleOutlined />;
  if (state === 'update') return <CloudDownloadOutlined />;
  if (state === 'latest') return <CheckCircleOutlined />;
  return <CloudSyncOutlined />;
}

export default function AboutModal({ open, onClose }: Props) {
  const [checking, setChecking] = useState(false);
  const [info, setInfo] = useState<UpdateInfo | null>(() => peekUpdateCache());
  const [error, setError] = useState('');
  const [appVersion, setAppVersion] = useState(__APP_VERSION__);

  useEffect(() => {
    let alive = true;
    api
      .serverVersion()
      .then((value) => {
        if (!alive) return;
        const version = (value as { version?: string } | undefined)?.version;
        if (version && version !== 'dev') setAppVersion(version);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const check = useCallback(async (force = false) => {
    const cached = force ? null : peekUpdateCache();
    if (cached) {
      setInfo(cached);
      setError('');
      setChecking(false);
      return;
    }
    setChecking(true);
    setError('');
    try {
      const result = await checkUpdateShared(force);
      setInfo(result);
    } catch (err) {
      setError(humanizeError(err, '检查更新失败'));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const cached = peekUpdateCache();
    if (cached) {
      setInfo(cached);
      setError('');
      setChecking(false);
      return;
    }
    void check();
  }, [open, check]);

  const updateState: UpdateState = checking
    ? 'checking'
    : error
      ? 'error'
      : info?.hasUpdate
        ? 'update'
        : info
          ? 'latest'
          : 'idle';
  const update = updateCopy(updateState, info, error);

  const quickLinks = [
    {
      href: REPO,
      icon: <GithubOutlined />,
      title: '前端仓库',
      tag: 'fanqie-desktop',
      desc: '界面、阅读器与主题',
    },
    {
      href: GATEWAY_REPO,
      icon: <ApiOutlined />,
      title: 'Go 网关',
      tag: 'fanqie-go',
      desc: '接口、同步与离线能力',
    },
    {
      href: ISSUES_URL,
      icon: <MessageOutlined />,
      title: '反馈问题',
      tag: 'Issues',
      desc: '问题反馈与功能建议',
    },
    {
      href: info?.url || RELEASES_URL,
      icon: <TagOutlined />,
      title: '版本发布',
      tag: 'Releases',
      desc: '更新记录与安装包',
    },
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={680}
      centered
      closeIcon={<CloseOutlined />}
      className="about-dialog"
      rootClassName="about-dialog-root"
    >
      <div className="about-modal">
        <header className="about-hero">
          <div className="about-hero-glow" aria-hidden="true" />
          <div className="about-brand">
            <div className="about-logo-wrap">
              <img className="about-logo" src={logo} alt="" draggable={false} />
            </div>
            <div className="about-brand-copy">
              <div className="about-kicker-row">
                <span className="about-kicker">OPEN SOURCE</span>
                <span className="about-kicker-dot" aria-hidden="true" />
                <span className="about-kicker">MIT LICENSE</span>
              </div>
              <h2 className="about-title">番茄小说桌面版</h2>
              <div className="about-version-row">
                <span className="about-version-chip">v{appVersion}</span>
                <span className="about-version-desc">第三方开源阅读器</span>
                {info?.hasUpdate && (
                  <span className="about-update-badge">可更新至 v{info.latest}</span>
                )}
              </div>
            </div>
          </div>
          <p className="about-desc">
            基于 Go 网关构建的第三方番茄小说客户端，支持小说、漫画、短剧、听书与离线缓存。
            前端与网关均开源，桌面端和浏览器可共用同一套服务，专注干净、流畅的阅读体验。
          </p>
        </header>

        <div className="about-body">
          <section className={`about-update-card is-${updateState}`} aria-live="polite">
            <span className="about-update-icon" aria-hidden="true">{updateIcon(updateState)}</span>
            <div className="about-update-copy">
              <strong className="about-update-title">{update.title}</strong>
              <span className="about-update-detail">{update.detail}</span>
            </div>
            {updateState === 'update' && info && (
              <a className="about-update-cta" href={info.url} target="_blank" rel="noreferrer">
                <CloudDownloadOutlined /> 去下载
              </a>
            )}
            <button
              type="button"
              className="about-refresh-btn"
              onClick={() => void check(true)}
              disabled={checking}
              title="重新检查更新"
              aria-label="重新检查更新"
            >
              <ReloadOutlined spin={checking} />
            </button>
          </section>

          <div className="about-link-grid" aria-label="开源与支持入口">
            {quickLinks.map((item) => (
              <a
                className="about-link-card"
                href={item.href}
                target="_blank"
                rel="noreferrer"
                key={item.title}
              >
                <span className="about-link-icon" aria-hidden="true">{item.icon}</span>
                <span className="about-link-copy">
                  <span className="about-link-title-row">
                    <strong>{item.title}</strong>
                    <em>{item.tag}</em>
                  </span>
                  <span className="about-link-desc">{item.desc}</span>
                </span>
                <ArrowUpOutlined className="about-link-arrow" aria-hidden="true" />
              </a>
            ))}
          </div>

          <section className="about-refs-section" aria-labelledby="about-refs-title">
            <div className="about-section-head">
              <div>
                <span className="about-eyebrow">CREDITS</span>
                <h3 id="about-refs-title">参考的开源项目</h3>
              </div>
              <span className="about-section-note">感谢这些项目铺路</span>
            </div>
            <div className="about-reference-list">
              {references.map((reference, index) => (
                <a
                  className="about-reference-row"
                  href={reference.url}
                  target="_blank"
                  rel="noreferrer"
                  key={reference.url}
                >
                  <span className="about-reference-index" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="about-reference-main">
                    <strong>{reference.name}</strong>
                    <small>{reference.note}</small>
                  </span>
                  <ArrowUpOutlined className="about-reference-arrow" aria-hidden="true" />
                </a>
              ))}
            </div>
          </section>

          <footer className="about-disclaimer">
            <span className="about-disclaimer-icon" aria-hidden="true">
              <SafetyCertificateOutlined />
            </span>
            <p className="about-disclaimer-copy">
              <strong>免责声明 · </strong>
              本软件与番茄小说及字节跳动无任何关联，仅供学习与技术研究，严禁商用。
            </p>
            <a
              className="about-disclaimer-link"
              href={`${REPO}/blob/main/DISCLAIMER.md`}
              target="_blank"
              rel="noreferrer"
            >
              完整声明
            </a>
          </footer>
        </div>
      </div>
    </Modal>
  );
}
