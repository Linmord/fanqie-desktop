import { useCallback, useEffect, useState } from 'react';
import { Modal } from 'antd';
import {
  CloudDownloadOutlined, GithubOutlined, MessageOutlined, ReloadOutlined,
} from '@ant-design/icons';
import InlineLoading from '@/components/InlineLoading';
import logo from '@/assets/logo.png';
import * as api from '@/services/api';
import { humanizeError } from '@/utils/toast';
import type { UpdateInfo } from '@/types';

// 本 fork 自己的仓库：按钮、issue、完整声明都指这里
const REPO = 'https://github.com/Linmord/fanqie-desktop';
const GATEWAY_REPO = 'https://github.com/Linmord/fanqie-go';

const references = [
  { name: 'Jees996/fanqie-novel-downloader', url: 'https://github.com/Jees996/fanqie-novel-downloader', note: 'App 接口签名与正文解密' },
  { name: 'naiyQAQ/fanqie-assistant', url: 'https://github.com/naiyQAQ/fanqie-assistant', note: '上游参考的加解密实现' },
  { name: 'MoYiC6/fanqie-desktop', url: 'https://github.com/MoYiC6/fanqie-desktop', note: '上游项目，漫画支持的起点' },
];

// 上游作者：这一版的漫画阅读是从他那份 Tauri 分支的改动里接过来的，
// 排版、离线和设置项是在他的基础上继续做的，所以在这里点名。
const upstreamThanks = {
  name: '辰ing',
  repo: 'https://github.com/MoYiC6/fanqie-desktop',
  note: '漫画书支持（解析、渲染、离线与设置项）在他那份分支的基础上继续完成',
};

interface Props {
  open: boolean;
  onClose: () => void;
}

// 一次会话里查到的结果留着，反复开关弹窗不必每次都打网络
let cachedUpdate: UpdateInfo | null = null;
let cachedAt = 0;
const CACHE_MS = 10 * 60 * 1000;

// 外链统一 target=_blank，由 installExternalLinks 交给系统浏览器打开
export default function AboutModal({ open, onClose }: Props) {
  const [checking, setChecking] = useState(false);
  const [info, setInfo] = useState<UpdateInfo | null>(cachedUpdate);
  const [error, setError] = useState('');

  const check = useCallback(async (force = false) => {
    if (!force && cachedUpdate && Date.now() - cachedAt < CACHE_MS) {
      setInfo(cachedUpdate);
      return;
    }
    setChecking(true);
    setError('');
    try {
      const res = await api.checkUpdate();
      cachedUpdate = res;
      cachedAt = Date.now();
      setInfo(res);
    } catch (err) {
      setError(humanizeError(err, '检查更新失败'));
    } finally {
      setChecking(false);
    }
  }, []);

  // 打开弹窗就静默查一次，有更新直接显示出来
  useEffect(() => {
    if (!open) return;
    if (Date.now() - cachedAt < CACHE_MS && cachedUpdate) {
      setInfo(cachedUpdate);
      return;
    }
    check();
  }, [open, check]);

  const versionLine = info?.hasUpdate ? (
    <span className="about-version-badge">有新版本 v{info.latest}</span>
  ) : null;

  return (
    <Modal open={open} onCancel={onClose} footer={null} width={420} centered>
      <div className="about-modal">
        <img className="about-logo" src={logo} alt="" />
        <h2 className="about-title">番茄小说桌面版</h2>
        <p className="about-version">
          v{__APP_VERSION__} · 开源 · MIT 协议{versionLine}
        </p>

        <p className="about-desc">
          开源的第三方番茄小说客户端。后端是 Go 网关，浏览器里也能直接读；
          这一版补上了漫画书：竖向长图、日漫与普通三种翻页，离线会连图一起下到本地。
        </p>

        <div className="about-update">
          {checking ? (
            <span className="about-update-text">
              <InlineLoading inline text="正在检查更新…" />
            </span>
          ) : error ? (
            <span className="about-update-text error">
              <span>检查更新失败：{error}</span>
            </span>
          ) : info?.hasUpdate ? (
            <span className="about-update-text">
              <span>发现新版本 v{info.latest}，当前 v{info.current}</span>
              <a className="about-update-btn" href={info.url} target="_blank" rel="noreferrer">
                <CloudDownloadOutlined /> 去下载
              </a>
            </span>
          ) : info ? (
            <span className="about-update-text ok">
              <span>已是最新版本（v{info.current}）</span>
            </span>
          ) : (
            <span className="about-update-text">
              <span>想知道有没有新版本？</span>
            </span>
          )}
          <button className="about-update-refresh" onClick={() => check(true)} disabled={checking} title="重新检查更新">
            {checking ? <InlineLoading inline text="" /> : <ReloadOutlined />}
          </button>
        </div>

        <div className="about-actions">
          <a className="about-btn primary" href={REPO} target="_blank" rel="noreferrer">
            <GithubOutlined /> 项目仓库
          </a>
          <a className="about-btn" href={`${REPO}/issues`} target="_blank" rel="noreferrer">
            <MessageOutlined /> 反馈问题
          </a>
        </div>

        <p className="about-links">
          <a href={REPO} target="_blank" rel="noreferrer">前端仓库</a>
          <i aria-hidden="true" />
          <a href={GATEWAY_REPO} target="_blank" rel="noreferrer">Go 网关</a>
          <i aria-hidden="true" />
          <a href={info?.url || `${REPO}/releases`} target="_blank" rel="noreferrer">版本发布</a>
        </p>

        <section className="about-section">
          <h3>参考的开源项目</h3>
          <ul className="about-refs">
            {references.map((r) => (
              <li key={r.url}>
                <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>
                <span>{r.note}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="about-section">
          <h3>特别感谢</h3>
          <ul className="about-refs">
            <li>
              <a href={upstreamThanks.repo} target="_blank" rel="noreferrer">{upstreamThanks.name}</a>
              <span>{upstreamThanks.note}</span>
            </li>
          </ul>
        </section>

        <section className="about-section">
          <h3>免责声明</h3>
          <p>
            本软件与番茄小说及北京字节跳动科技有限公司无任何关联，仅供学习与技术研究，严禁商用。
            <a href={`${REPO}/blob/main/DISCLAIMER.md`} target="_blank" rel="noreferrer">完整声明</a>
          </p>
        </section>
      </div>
    </Modal>
  );
}
