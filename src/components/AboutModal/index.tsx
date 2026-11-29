import { Modal } from 'antd';
import { GithubOutlined, MessageOutlined } from '@ant-design/icons';
import logo from '@/assets/logo.png';

const REPO = 'https://github.com/MoYiC6/fanqie-desktop';
const FORK_REPO = 'https://github.com/Linmord/fanqie-desktop';
const GATEWAY_REPO = 'https://github.com/Linmord/fanqie-go';

// 本 fork 相对上游做的事，改了这里等于同时改了「关于」弹窗里给用户看的说明
const forkChanges = [
  {
    name: 'Go 重写的后端网关',
    url: GATEWAY_REPO,
    note: '把上游的 Rust 后端逐接口移植成 Go（crypto ⇄ fcrypto、webapi、appapi），并让 fanqie-server 直接托管这份前端，纯浏览器也能跑',
  },
  {
    name: '听书倍速加到 3x',
    url: '',
    note: '原来最高 2x，现在补上 2.5x 与 3x',
  },
  {
    name: '新增「历史」页',
    url: '',
    note: '番茄没有独立的历史接口，这里用云书架按最近阅读时间倒序，单独做成一个入口',
  },
  {
    name: '修复书籍状态显示',
    url: '',
    note: '网页端 creationStatus 的语义是 0 = 已完结、1 = 连载中，上游解析反了，导致所有书都显示已完结',
  },
];

const references = [
  { name: 'Jees996/fanqie-novel-downloader', url: 'https://github.com/Jees996/fanqie-novel-downloader', note: 'App 接口签名与正文解密' },
  { name: 'naiyQAQ/fanqie-assistant', url: 'https://github.com/naiyQAQ/fanqie-assistant', note: '上游参考的加解密实现' },
];

interface Props {
  open: boolean;
  onClose: () => void;
}

// 外链统一 target=_blank，由 installExternalLinks 交给系统浏览器打开
export default function AboutModal({ open, onClose }: Props) {
  return (
    <Modal open={open} onCancel={onClose} footer={null} width={440} centered>
      <div className="about-modal">
        <img className="about-logo" src={logo} alt="" />
        <h2 className="about-title">番茄小说桌面版</h2>
        <p className="about-version">v{__APP_VERSION__} · 开源 · MIT 协议</p>

        <p className="about-desc">
          这是一个开源的非官方第三方客户端，全部代码公开在 GitHub。欢迎 Star、反馈问题或参与贡献。
        </p>

        <div className="about-actions">
          <a className="about-btn primary" href={REPO} target="_blank" rel="noreferrer">
            <GithubOutlined /> GitHub 开源地址
          </a>
          <a className="about-btn" href={`${REPO}/issues`} target="_blank" rel="noreferrer">
            <MessageOutlined /> 反馈问题
          </a>
        </div>

        <section className="about-section">
          <h3>本版（Linmord fork）的改动</h3>
          <p className="about-fork-note">
            这一版在上游基础上做了下面的改动，后端换成了 Go 实现：
            <a href={FORK_REPO} target="_blank" rel="noreferrer">前端仓库</a>
            <a href={GATEWAY_REPO} target="_blank" rel="noreferrer">Go 网关</a>
          </p>
          <ul>
            {forkChanges.map((c) => (
              <li key={c.name}>
                {c.url ? (
                  <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a>
                ) : (
                  <strong>{c.name}</strong>
                )}
                <span>{c.note}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="about-section">
          <h3>参考的开源项目</h3>
          <ul>
            {references.map((r) => (
              <li key={r.url}>
                <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>
                <span>{r.note}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="about-section">
          <h3>免责声明</h3>
          <p>
            本软件与番茄小说及北京字节跳动科技有限公司无任何关联，仅供学习与技术研究，严禁商用。本软件不存储、不分发任何小说内容，作品版权归作者和平台所有，请支持正版。
            <a href={`${REPO}/blob/main/DISCLAIMER.md`} target="_blank" rel="noreferrer">完整声明</a>
          </p>
        </section>
      </div>
    </Modal>
  );
}
