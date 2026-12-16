import { useCallback, useEffect, useMemo, useState } from 'react';
import { Checkbox, ConfigProvider, Modal, message } from 'antd';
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
import BackgroundSettingsPanel from '@/components/BackgroundSettingsPanel';
import { humanizeError } from '@/utils/toast';
import type { AppPaths, CacheResource, CacheStat } from '@/types';

const KIND_LABEL: Record<string, string> = {
  chapters: '正文缓存',
  images: '漫画图片',
  offline: '离线缓存',
  audio: '听书音频',
  drama: '短剧视频',
  fonts: '字体',
};

const KIND_ORDER = ['chapters', 'images', 'offline', 'audio', 'drama', 'fonts'];

function kindOf(stat: CacheStat): string {
  return KIND_ORDER.find((kind) => stat.dir.toLowerCase().includes(kind)) || stat.dir;
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export default function Settings() {
  const readerTheme = useReader((state) => state.settings.theme);
  const appDark = useTheme((state) => state.dark);
  const tabLimit = useSidebarTabs((state) => state.limit);
  const setTabLimit = useSidebarTabs((state) => state.setLimit);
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
  const [cacheKind, setCacheKind] = useState('');
  const [resources, setResources] = useState<CacheResource[]>([]);
  const [resourceLoading, setResourceLoading] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const refresh = useCallback(() => {
    setLoading(true);
    api.appPaths().then((result) => {
      setPaths(result);
      setDirInput(result.root);
    }).catch(() => undefined).finally(() => setLoading(false));
    api.cacheStats().then(setStats).catch(() => undefined);
    api.getExternal().then(setExternal).catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const total = useMemo(() => stats.reduce((sum, stat) => sum + stat.bytes, 0), [stats]);

  const openCache = useCallback(async (kind: string) => {
    if (!api.canCacheResources) {
      message.warning('当前服务端不支持逐条清理，请使用新版客户端');
      return;
    }
    setCacheKind(kind);
    setSelectedKeys(new Set());
    setResources([]);
    setResourceLoading(true);
    try {
      const list = await api.cacheResources(kind);
      setResources(list);
      if (!list.length) message.info('这一类暂时没有可清理的资源');
    } catch (error) {
      message.error(humanizeError(error, '读取缓存列表失败'));
    } finally {
      setResourceLoading(false);
    }
  }, []);

  const closeCache = () => {
    if (busy === 'cache') return;
    setCacheKind('');
    setResources([]);
    setSelectedKeys(new Set());
  };

  const toggleResource = (key: string, checked: boolean) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const deletableResources = resources.filter((item) => item.deletable !== false);
  const allSelected = deletableResources.length > 0
    && deletableResources.every((item) => selectedKeys.has(item.key));
  const selectedBytes = resources
    .filter((item) => selectedKeys.has(item.key))
    .reduce((sum, item) => sum + item.bytes, 0);

  const removeSelected = useCallback(async () => {
    const keys = [...selectedKeys];
    if (!cacheKind || !keys.length) return;
    setBusy('cache');
    try {
      const result = await api.clearCacheEntries(cacheKind, keys);
      message.success(`已删除 ${result.removed} 个文件，释放 ${humanBytes(result.bytes)}`);
      setSelectedKeys(new Set());
      const list = await api.cacheResources(cacheKind);
      setResources(list);
      refresh();
    } catch (error) {
      message.error(humanizeError(error, '删除选中缓存失败'));
    } finally {
      setBusy('');
    }
  }, [cacheKind, refresh, selectedKeys]);

  const migrateDir = useCallback(async () => {
    const dir = dirInput.trim();
    if (!dir) return;
    setBusy('dir');
    try {
      const result = await api.setDataDir(dir);
      message.success(`已迁移数据目录到 ${result.root}（迁移 ${result.moved} 个缓存目录）`);
      setDirModal(false);
      refresh();
    } catch (error) {
      message.error(humanizeError(error, '迁移失败'));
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
    } catch (error) {
      message.error(humanizeError(error, '保存失败'));
    } finally {
      setBusy('');
    }
  }, [ffmpegInput, refresh]);

  return (
    <ConfigProvider theme={antdTheme}>
      <div className="settings-page" style={themeVars}>
        <h1 className="page-title">设置</h1>
        <BackgroundSettingsPanel />

        <section className="settings-section">
          <h2 className="settings-section-title"><AppstoreOutlined /> 侧栏标签</h2>
          <p className="settings-hint">
            正文、漫画、短剧、听书分别保留最近 N 个标签；例如每类 6 个，总计最多 24 个。
          </p>
          <div className="settings-row">
            <span className="settings-label">每类标签上限</span>
            <div className="settings-tab-options" role="radiogroup" aria-label="每类侧栏标签数量">
              {SIDEBAR_TAB_LIMITS.map((value) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={tabLimit === value}
                  className={`settings-tab-option${tabLimit === value ? ' active' : ''}`}
                  key={value}
                  onClick={() => setTabLimit(value)}
                >
                  {value} 个/类
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title"><FolderOpenOutlined /> 数据目录</h2>
          <p className="settings-hint">
            缓存按类型、书名或资源 ID 分目录保存；配置与登录信息仍保存在用户配置目录。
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
          <h2 className="settings-section-title"><CloudDownloadOutlined /> 缓存占用</h2>
          <div className="settings-total">
            <span>共 <strong>{stats.length}</strong> 类缓存 · 合计 <strong>{humanBytes(total)}</strong></span>
            <span className="settings-hint-inline">点击某一类的「清理」后，再勾选具体书目，不会整类误删。</span>
          </div>
          {loading ? <InlineLoading text="正在统计缓存…" /> : (
            <div className="settings-cache-list">
              {stats.map((stat) => {
                const kind = kindOf(stat);
                return (
                  <div className="settings-cache-row" key={stat.dir}>
                    <div className="settings-cache-info">
                      <span className="settings-cache-name">{stat.name}</span>
                      <span className="settings-cache-dir" title={stat.dir}>{stat.dir}</span>
                    </div>
                    <div className="settings-cache-meta">
                      <span>{stat.files} 个文件 · {humanBytes(stat.bytes)}</span>
                      <button
                        type="button"
                        className="settings-cache-clear"
                        disabled={!!busy || stat.bytes === 0}
                        onClick={() => void openCache(kind)}
                      >
                        <ClearOutlined /> 清理
                      </button>
                    </div>
                  </div>
                );
              })}
              {stats.length === 0 && <p className="settings-empty">暂无缓存数据</p>}
            </div>
          )}
        </section>
      </div>

      <Modal
        open={!!cacheKind}
        title={`清理${KIND_LABEL[cacheKind] || '缓存'}`}
        width={680}
        okText={`删除选中${selectedKeys.size ? `（${selectedKeys.size}）` : ''}`}
        cancelText="取消"
        onOk={() => void removeSelected()}
        onCancel={closeCache}
        okButtonProps={{ danger: true, disabled: selectedKeys.size === 0, loading: busy === 'cache' }}
        cancelButtonProps={{ disabled: busy === 'cache' }}
        maskClosable={busy !== 'cache'}
        keyboard={busy !== 'cache'}
      >
        <div className="settings-resource-toolbar">
          <Checkbox
            checked={allSelected}
            indeterminate={selectedKeys.size > 0 && !allSelected}
            disabled={!deletableResources.length || busy === 'cache'}
            onChange={(event) => {
              setSelectedKeys(event.target.checked
                ? new Set(deletableResources.map((item) => item.key))
                : new Set());
            }}
          >
            全选当前列表
          </Checkbox>
          <span>已选 {selectedKeys.size} 项 · {humanBytes(selectedBytes)}</span>
        </div>
        <p className="settings-modal-hint">
          默认不勾选任何内容。离线书籍、正在播放或下载中的资源可能受保护，无法删除。
        </p>
        {resourceLoading ? <InlineLoading text="正在读取已保存的资源…" /> : (
          <div className="settings-resource-list">
            {resources.map((item) => {
              const disabled = item.deletable === false || busy === 'cache';
              return (
                <label className="settings-resource-row" key={`${item.kind}:${item.key}`}>
                  <Checkbox
                    checked={selectedKeys.has(item.key)}
                    disabled={disabled}
                    onChange={(event) => toggleResource(item.key, event.target.checked)}
                  />
                  <span className="settings-resource-info">
                    <span className="settings-resource-title">
                      {item.title || item.bookId || item.key}
                      {item.offline && <em>离线</em>}
                      {item.deletable === false && <em className="protected">受保护</em>}
                    </span>
                    <span className="settings-resource-detail" title={item.dir}>
                      {[item.detail, item.bookId].filter(Boolean).join(' · ') || item.key}
                    </span>
                  </span>
                  <span className="settings-resource-size">
                    {item.files} 个文件<br />{humanBytes(item.bytes)}
                  </span>
                </label>
              );
            })}
            {!resources.length && <p className="settings-empty">没有可显示的资源</p>}
          </div>
        )}
      </Modal>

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
          把现有缓存合并复制到新目录，成功后立即切换并清理旧缓存；配置与登录信息不受影响。
        </p>
        <input className="settings-dir-input" value={dirInput} onChange={(event) => setDirInput(event.target.value)} />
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
        <p className="settings-modal-hint">填写 ffmpeg 可执行文件的完整路径；留空则使用系统 PATH。</p>
        <input className="settings-dir-input" value={ffmpegInput} onChange={(event) => setFfmpegInput(event.target.value)} />
      </Modal>
    </ConfigProvider>
  );
}

export const settingsRoute = '/settings';
