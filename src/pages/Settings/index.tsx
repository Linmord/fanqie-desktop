import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfigProvider, Modal, message, Popconfirm } from 'antd';
import {
  AppstoreOutlined, ClearOutlined, CloudDownloadOutlined, FolderOpenOutlined, ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import * as api from '@/services/api';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { SIDEBAR_TAB_LIMITS, useSidebarTabs } from '@/stores/tabs';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import InlineLoading from '@/components/InlineLoading';
import { humanizeError } from '@/utils/toast';
import type { AppPaths, CacheStat } from '@/types';

const KIND_LABEL: Record<string, string> = {
  chapters: '正文缓存',
  images: '漫画图片',
  offline: '离线缓存',
  audio: '听书音频',
  drama: '短剧视频',
  fonts: '字体',
};

const KIND_ORDER = ['chapters', 'images', 'offline', 'audio', 'drama', 'fonts'];

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** 设置页：数据目录 / 外部组件 / 缓存占用与清理。只把配置文件留在用户目录，其余缓存都随数据目录走。 */
export default function Settings() {
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const tabLimit = useSidebarTabs((s) => s.limit);
  const setTabLimit = useSidebarTabs((s) => s.setLimit);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);

  const [paths, setPaths] = useState<AppPaths | null>(null);
  const [stats, setStats] = useState<CacheStat[]>([]);
  const [external, setExternal] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [dirInput, setDirInput] = useState('');
  const [ffmpegInput, setFfmpegInput] = useState('');
  const [dirModal, setDirModal] = useState(false);
  const [ffmpegModal, setFfmpegModal] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    api
      .appPaths()
      .then((p) => {
        setPaths(p);
        setDirInput(p.root);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
    api.cacheStats().then(setStats).catch(() => undefined);
    api.getExternal().then(setExternal).catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const total = useMemo(() => stats.reduce((s, st) => s + st.bytes, 0), [stats]);

  const clearCache = useCallback(
    async (kind: string) => {
      setBusy(kind);
      try {
        const r = await api.clearCache(kind);
        message.success(`已清理 ${KIND_LABEL[kind] || kind}：删除 ${r.removed} 个文件，释放 ${humanBytes(r.bytes)}`);
        refresh();
      } catch (e) {
        message.error(humanizeError(e, '清理失败'));
      } finally {
        setBusy('');
      }
    },
    [refresh],
  );

  const migrateDir = useCallback(async () => {
    const dir = dirInput.trim();
    if (!dir) return;
    setBusy('dir');
    try {
      const r = await api.setDataDir(dir);
      message.success(`已迁移数据目录到 ${r.root}（迁移 ${r.moved} 个缓存目录）`);
      setDirModal(false);
      refresh();
    } catch (e) {
      message.error(humanizeError(e, '迁移失败'));
    } finally {
      setBusy('');
    }
  }, [dirInput, refresh]);

  const saveFfmpeg = useCallback(async () => {
    const path = ffmpegInput.trim();
    if (!path) return;
    setBusy('ffmpeg');
    try {
      await api.setFFmpeg(path);
      message.success('已保存外部组件路径');
      setFfmpegModal(false);
      refresh();
    } catch (e) {
      message.error(humanizeError(e, '保存失败'));
    } finally {
      setBusy('');
    }
  }, [ffmpegInput, refresh]);

  const row = (st: CacheStat) => (
    <div className="settings-cache-row" key={st.dir}>
      <div className="settings-cache-info">
        <span className="settings-cache-name">{st.name}</span>
        <span className="settings-cache-dir" title={st.dir}>{st.dir}</span>
      </div>
      <div className="settings-cache-meta">
        <span>{st.files} 个文件 · {humanBytes(st.bytes)}</span>
        <Popconfirm
          title={`确定清理「${st.name}」吗？`}
          description="清理后需要重新下载对应内容。"
          okText="清理"
          cancelText="取消"
          onConfirm={() => clearCache(KIND_ORDER.find((k) => st.dir.includes(k)) || st.dir)}
        >
          <button className="settings-cache-clear" disabled={!!busy} title={`清理${st.name}`}>
            <ClearOutlined /> 清理
          </button>
        </Popconfirm>
      </div>
    </div>
  );

  return (
    <ConfigProvider theme={antdTheme}>
      <div className="settings-page" style={themeVars}>
        <h1 className="page-title">设置</h1>

        <section className="settings-section">
          <h2 className="settings-section-title">
            <AppstoreOutlined /> 侧栏标签
          </h2>
          <p className="settings-hint">
            左侧栏「打开的标签」最多保留几本书或短剧；达到上限后，最早打开的标签会先被替换。
          </p>
          <div className="settings-row">
            <span className="settings-label">标签数量</span>
            <div className="settings-tab-options" role="radiogroup" aria-label="侧栏标签数量">
              {SIDEBAR_TAB_LIMITS.map((value) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={tabLimit === value}
                  className={`settings-tab-option${tabLimit === value ? ' active' : ''}`}
                  key={value}
                  onClick={() => setTabLimit(value)}
                >
                  {value} 个
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">
            <FolderOpenOutlined /> 数据目录
          </h2>
          <p className="settings-hint">
            正文、漫画、离线、听书、短剧、字体等缓存都在数据目录里；只保留设置配置文件在用户目录。
          </p>
          <div className="settings-row">
            <span className="settings-label">当前目录</span>
            <code className="settings-value" title={paths?.root}>{paths?.root || '加载中…'}</code>
          </div>
          <div className="settings-row">
            <span className="settings-label">外部组件</span>
            <code className="settings-value" title={external.ffmpeg || '未设置'}>
              {external.ffmpeg || '未设置（使用系统 PATH）'}
            </code>
          </div>
          <div className="settings-actions">
            <button className="btn-primary" onClick={() => setDirModal(true)} disabled={!!busy}>
              <FolderOpenOutlined /> 迁移数据目录
            </button>
            <button className="btn-secondary" onClick={() => setFfmpegModal(true)} disabled={!!busy}>
              <SettingOutlined /> 设置外部组件
            </button>
            <button className="btn-secondary" onClick={refresh} disabled={loading || !!busy}>
              <ReloadOutlined /> 刷新
            </button>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">
            <CloudDownloadOutlined /> 缓存占用
          </h2>
          <div className="settings-total">
            共 <strong>{stats.length}</strong> 类缓存 · 合计 <strong>{humanBytes(total)}</strong>
          </div>
          {loading ? (
            <InlineLoading text="正在统计缓存…" />
          ) : (
            <div className="settings-cache-list">
              {stats.map(row)}
              {stats.length === 0 && <p className="settings-empty">暂无缓存数据</p>}
            </div>
          )}
        </section>
      </div>

      <Modal
        open={dirModal}
        title="迁移数据目录"
        okText="迁移"
        cancelText="取消"
        onOk={migrateDir}
        onCancel={() => setDirModal(false)}
        maskClosable={busy !== 'dir'}
        keyboard={busy !== 'dir'}
        closable={busy !== 'dir'}
        cancelButtonProps={{ disabled: busy === 'dir' }}
        confirmLoading={busy === 'dir'}
        okButtonProps={{ disabled: !dirInput.trim() }}
      >
        <p className="settings-modal-hint">
          把现有缓存合并复制到新目录，成功后立即切换并清理旧缓存；配置与小文件保存在用户配置目录，不受影响。
        </p>
        <input
          className="settings-dir-input"
          value={dirInput}
          onChange={(e) => setDirInput(e.target.value)}
          placeholder="例如 D:\\fanqie-data"
        />
      </Modal>

      <Modal
        open={ffmpegModal}
        title="设置外部组件（ffmpeg）"
        okText="保存"
        cancelText="取消"
        onOk={saveFfmpeg}
        onCancel={() => setFfmpegModal(false)}
        maskClosable={busy !== 'ffmpeg'}
        keyboard={busy !== 'ffmpeg'}
        closable={busy !== 'ffmpeg'}
        cancelButtonProps={{ disabled: busy === 'ffmpeg' }}
        confirmLoading={busy === 'ffmpeg'}
        okButtonProps={{ disabled: !ffmpegInput.trim() }}
      >
        <p className="settings-modal-hint">
          填写 ffmpeg 可执行文件的完整路径；留空则使用系统 PATH 里的 ffmpeg。
        </p>
        <input
          className="settings-dir-input"
          value={ffmpegInput}
          onChange={(e) => setFfmpegInput(e.target.value)}
          placeholder="例如 D:\\ffmpeg\\bin\\ffmpeg.exe"
        />
      </Modal>
    </ConfigProvider>
  );
}
// 设置页入口（侧栏/关于）用到的跳转在 App.tsx 里
export const settingsRoute = '/settings';
