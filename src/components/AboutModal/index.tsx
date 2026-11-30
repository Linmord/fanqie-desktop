import { Modal } from 'antd';
import { GithubOutlined, MessageOutlined } from '@ant-design/icons';
import logo from '@/assets/logo.png';

// 本 fork 自己的仓库：按钮、issue、完整声明都指这里
const REPO = 'https://github.com/Linmord/fanqie-desktop';
const GATEWAY_REPO = 'https://github.com/Linmord/fanqie-go';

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
    <Modal open={open} onCancel={onClose} footer={null} width={420} centered>
      <div className="about-modal">
        <img className="about-logo" src={logo} alt="" />
        <h2 className="about-title">番茄小说桌面版</h2>
        <p className="about-version">v{__APP_VERSION__} · 开源 · MIT 协议</p>

        <p className="about-desc">
          开源的第三方番茄小说客户端。这一版把后端从 Rust 重写成了 Go 网关，浏览器里也能直接读。
        </p>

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
