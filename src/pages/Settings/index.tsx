import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Checkbox, ConfigProvider, Modal, Slider } from 'antd';
import { ClearOutlined, ReloadOutlined } from '@ant-design/icons';
import * as api from '@/services/api';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { SIDEBAR_TAB_LIMITS, useSidebarTabs } from '@/stores/tabs';
import { useAccount } from '@/stores/account';
import { usePlayerVolume } from '@/stores/playerVolume';
import {
  DRAMA_ORIENTATIONS,
  DRAMA_ORIENTATION_LABEL,
  DRAMA_RATES,
  DRAMA_RATIOS,
  DRAMA_RATIO_LABEL,
  DRAMA_QUALITY_OPTIONS,
  normalizeDramaPlayerPrefs,
  patchDramaPlayerPrefs,
  readDramaPlayerPrefs,
  readDramaQualityPreference,
  readDramaTranscodeCorePreference,
  writeDramaQualityPreference,
  writeDramaTranscodeCorePreference,
  type DramaPlayerPrefs,
  type DramaRatio,
} from '@/services/playbackPrefs';
import {
  TRANSCODE_CORE_OPTIONS,
  formatTranscodeMemory,
  normalizeTranscodeCorePreference,
  readTranscodeHardware,
  resolveTranscodeJobPlan,
  type TranscodeCorePreference,
} from '@/services/transcodeCores';
import {
  COMIC_QUALITY_OPTIONS as COMIC_DOWNLOAD_QUALITY_OPTIONS,
  normalizeComicQuality,
  readComicDownloadQuality,
  writeComicDownloadQuality,
} from '@/services/downloadPrefs';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import InlineLoading from '@/components/InlineLoading';
import BackgroundSettingsPanel from '@/components/BackgroundSettingsPanel';
import DeviceRegistrationSettings from '@/components/DeviceRegistrationSettings';
import { humanizeError } from '@/utils/toast';
import type { AppPaths, CacheResource, CacheStat, ComicQuality } from '@/types';

const KIND_LABEL: Record<string, string> = {
  chapters: '正文缓存',
  images: '漫画图片',
  offline: '离线缓存',
  audio: '听书音频',
  drama: '短剧视频',
  fonts: '字体',
};

const KIND_ORDER = ['chapters', 'images', 'offline', 'audio', 'drama', 'fonts'];

type SettingsTab = 'general' | 'appearance' | 'storage' | 'device';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; hint: string }> = [
  { id: 'general', label: '通用', hint: '侧栏、下载与数据目录' },
  { id: 'appearance', label: '外观', hint: '背景与动效' },
  { id: 'storage', label: '存储', hint: '缓存清理' },
  { id: 'device', label: '设备指纹', hint: '身份与画像' },
];

const SETTINGS_TAB_KEY = 'fanqie.settings.tab';

function loadSettingsTab(): SettingsTab {
  try {
    const saved = window.localStorage.getItem(SETTINGS_TAB_KEY);
    if (saved === 'general' || saved === 'appearance' || saved === 'storage' || saved === 'device') {
      return saved;
    }
  } catch {
    return 'general';
  }
  return 'general';
}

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
  const { message } = AntApp.useApp();
  const readerTheme = useReader((state) => state.settings.theme);
  const appDark = useTheme((state) => state.dark);
  const tabLimit = useSidebarTabs((state) => state.limit);
  const setTabLimit = useSidebarTabs((state) => state.setLimit);
  const currentAccountId = useAccount((state) => state.currentAccountId);
  const accountName = useAccount((state) => state.user?.name || '');
  const volume = usePlayerVolume((state) => state.volume);
  const muted = usePlayerVolume((state) => state.muted);
  const setVolumePercent = usePlayerVolume((state) => state.setPercent);
  const toggleMute = usePlayerVolume((state) => state.toggleMute);
  const [dramaQuality, setDramaQuality] = useState(() => readDramaQualityPreference());
  const [comicDownloadQuality, setComicDownloadQuality] = useState<ComicQuality>(() => readComicDownloadQuality());
  const [playerPrefs, setPlayerPrefs] = useState<DramaPlayerPrefs>(() => readDramaPlayerPrefs());
  const [transcodeCores, setTranscodeCores] = useState<TranscodeCorePreference>(() => readDramaTranscodeCorePreference());
  const transcodeHardware = useMemo(() => readTranscodeHardware(), []);
  const transcodePlan = useMemo(() => resolveTranscodeJobPlan(
    transcodeCores,
    transcodeHardware.reportedHardwareConcurrency ?? undefined,
    transcodeHardware.deviceMemoryGb ?? undefined,
  ), [transcodeCores, transcodeHardware]);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);

  const [paths, setPaths] = useState<AppPaths | null>(null);
  const [stats, setStats] = useState<CacheStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [dirInput, setDirInput] = useState('');
  const [dirModal, setDirModal] = useState(false);
  const [cacheKind, setCacheKind] = useState('');
  const [resources, setResources] = useState<CacheResource[]>([]);
  const [resourceLoading, setResourceLoading] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<SettingsTab>(loadSettingsTab);

  const refresh = useCallback(() => {
    setLoading(true);
    api.appPaths().then((result) => {
      setPaths(result);
      setDirInput(result.root);
    }).catch(() => undefined).finally(() => setLoading(false));
    api.cacheStats().then(setStats).catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    setDramaQuality(readDramaQualityPreference());
    setComicDownloadQuality(readComicDownloadQuality());
    setPlayerPrefs(readDramaPlayerPrefs());
    setTranscodeCores(readDramaTranscodeCorePreference());
  }, [currentAccountId]);

  const total = useMemo(() => stats.reduce((sum, stat) => sum + stat.bytes, 0), [stats]);
  const totalFiles = useMemo(() => stats.reduce((sum, stat) => sum + stat.files, 0), [stats]);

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

  const changeTab = (next: SettingsTab) => {
    setTab(next);
    try {
      window.localStorage.setItem(SETTINGS_TAB_KEY, next);
    } catch {
      return;
    }
  };

  const changeDramaQuality = (value: string) => {
    setDramaQuality(value);
    writeDramaQualityPreference(value);
  };

  const changeTranscodeCores = (value: TranscodeCorePreference) => {
    setTranscodeCores(value);
    writeDramaTranscodeCorePreference(value);
  };

  const changeComicDownloadQuality = (value: string) => {
    const next = normalizeComicQuality(value);
    setComicDownloadQuality(next);
    writeComicDownloadQuality(next);
  };

  const changePlaybackPrefs = (patch: Partial<DramaPlayerPrefs>) => {
    setPlayerPrefs((current) => normalizeDramaPlayerPrefs({ ...current, ...patch }));
    patchDramaPlayerPrefs(patch);
  };

  const volumePercent = muted ? 0 : Math.round(volume * 100);

  return (
    <ConfigProvider theme={antdTheme}>
      <div className="settings-page" style={themeVars}>
        <header className="settings-page-head">
          <div className="settings-page-heading">
            <h1 className="settings-title">设置</h1>
            <p className="settings-page-subtitle">播放、外观、存储与设备指纹</p>
          </div>
          <button
            type="button"
            className="settings-refresh-btn"
            onClick={refresh}
            disabled={loading || !!busy}
          >
            <ReloadOutlined /> 刷新
          </button>
        </header>

        <div className="settings-shell">
          <nav className="settings-nav" aria-label="设置分类">
            {SETTINGS_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${tab === item.id ? ' active' : ''}`}
                onClick={() => changeTab(item.id)}
              >
                <strong>{item.label}</strong>
                <span>{item.hint}</span>
              </button>
            ))}
          </nav>

          <div className="settings-main">
            {tab === 'general' && (
              <>
                <section className="settings-section">
                  <div className="settings-panel-head">
                    <div>
                      <h2 className="settings-section-title">侧栏标签</h2>
                      <p className="settings-hint">每类保留最近标签，小说、漫画、短剧和听书互不挤占。</p>
                    </div>
                  </div>
                  <div className="settings-choice-row">
                    <span className="settings-row-label">每类保留数量</span>
                    <div className="settings-segment" role="radiogroup" aria-label="每类侧栏标签数量">
                      {SIDEBAR_TAB_LIMITS.map((value) => (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={tabLimit === value}
                          className={tabLimit === value ? 'active' : ''}
                          key={value}
                          onClick={() => setTabLimit(value)}
                        >
                          每类 {value} 个
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-panel-head">
                    <div>
                      <h2 className="settings-section-title">下载与离线</h2>
                      <p className="settings-hint">
                        漫画离线下载默认画质按账号记忆；短剧下载沿用「短剧与播放」里的默认清晰度，
                        也可在短剧选集或下载页里单独切换。批量下载会先拉完一批密文，再按队列解密准备。
                      </p>
                    </div>
                  </div>
                  <div className="settings-pref-list">
                    <div className="settings-choice-row">
                      <span className="settings-row-label">漫画下载画质</span>
                      <select
                        className="settings-select"
                        aria-label="漫画下载画质"
                        value={comicDownloadQuality}
                        onChange={(event) => changeComicDownloadQuality(event.target.value)}
                      >
                        {COMIC_DOWNLOAD_QUALITY_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-panel-head">
                    <div>
                      <h2 className="settings-section-title">短剧与播放</h2>
                      <p className="settings-hint">
                        清晰度、倍速、画面比例、播放方向、弹幕和音量按账号分别记忆
                        {accountName ? `，当前账号：${accountName}` : ''}。
                      </p>
                    </div>
                  </div>
                  <div className="settings-pref-list">
                    <div className="settings-choice-row">
                      <span className="settings-row-label">默认清晰度</span>
                      <select
                        className="settings-select"
                        aria-label="短剧默认清晰度"
                        value={dramaQuality}
                        onChange={(event) => changeDramaQuality(event.target.value)}
                      >
                        {DRAMA_QUALITY_OPTIONS.map((option) => (
                          <option key={option.value || 'auto'} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">VVC 转码资源</span>
                      <select
                        className="settings-select"
                        aria-label="VVC 转码核心数"
                        value={transcodeCores}
                        onChange={(event) => changeTranscodeCores(
                          normalizeTranscodeCorePreference(event.target.value),
                        )}
                      >
                        {TRANSCODE_CORE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </div>
                    <p className="settings-hint">
                      本机 {transcodeHardware.logicalCores} 逻辑核
                      {transcodeHardware.reportedHardwareConcurrency === null ? '（未识别，按 4 核保守估算）' : ''}
                      {' · '}{formatTranscodeMemory(transcodeHardware.deviceMemoryGb)}
                      {' · '}当前生效 {transcodePlan.effectiveCores} 核（{transcodePlan.decode} 解码 + {transcodePlan.encode} 编码）。
                      自动档会按本机核数与内存自动降档且绝不超过真实核数；节能（2 核）约 1.5–2.5 分钟/集、内存更低，
                      均衡（4 核）约 35–60 秒/集，性能（8 核）约 20–30 秒/集、内存更高。
                      离线下载与网页流式转码共用此设置，下次开始转码/起播生效。
                    </p>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">默认倍速</span>
                      <select
                        className="settings-select"
                        aria-label="短剧默认倍速"
                        value={playerPrefs.rate}
                        onChange={(event) => changePlaybackPrefs({ rate: Number(event.target.value) || 1 })}
                      >
                        {DRAMA_RATES.map((rate) => (
                          <option key={rate} value={rate}>{rate}x</option>
                        ))}
                      </select>
                    </div>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">画面比例</span>
                      <div className="settings-segment" role="radiogroup" aria-label="短剧默认画面比例">
                        {DRAMA_RATIOS.map((value) => (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={playerPrefs.ratio === value}
                            className={playerPrefs.ratio === value ? 'active' : ''}
                            key={value}
                            onClick={() => changePlaybackPrefs({ ratio: value as DramaRatio })}
                          >
                            {DRAMA_RATIO_LABEL[value]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">播放方向</span>
                      <div className="settings-segment" role="radiogroup" aria-label="短剧默认播放方向">
                        {DRAMA_ORIENTATIONS.map((value) => (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={playerPrefs.orientation === value}
                            className={playerPrefs.orientation === value ? 'active' : ''}
                            key={value}
                            onClick={() => changePlaybackPrefs({ orientation: value })}
                          >
                            {DRAMA_ORIENTATION_LABEL[value]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="settings-hint">
                      自动会按实际视频宽高决定横屏或竖屏；播放页内临时切换横竖屏不会改动这里。
                    </p>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">弹幕</span>
                      <Checkbox
                        checked={playerPrefs.danmakuOn}
                        onChange={(event) => changePlaybackPrefs({ danmakuOn: event.target.checked })}
                      >
                        {playerPrefs.danmakuOn ? '默认开启' : '默认关闭'}
                      </Checkbox>
                    </div>
                    <div className="settings-choice-row">
                      <span className="settings-row-label">播放音量</span>
                      <div className="settings-volume-row">
                        <Slider
                          className="settings-volume-slider"
                          min={0}
                          max={100}
                          step={1}
                          value={volumePercent}
                          aria-label="播放默认音量"
                          tooltip={{ formatter: (value) => `${value ?? 0}%` }}
                          onChange={(value) => setVolumePercent(Number(value))}
                        />
                        <span className="settings-volume-value">{volumePercent}%</span>
                        <button
                          type="button"
                          className="settings-text-btn"
                          onClick={toggleMute}
                        >
                          {muted ? '取消静音' : '静音'}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-panel-head">
                    <div>
                      <h2 className="settings-section-title">数据目录</h2>
                      <p className="settings-hint">只在需要迁移缓存时调整，登录信息不受影响。</p>
                    </div>
                  </div>
                  <div className="settings-kv-list">
                    <div className="settings-kv">
                      <span>数据目录</span>
                      <code title={paths?.root}>{paths?.root || '加载中…'}</code>
                      <button className="btn-secondary settings-row-btn" onClick={() => setDirModal(true)} disabled={!!busy}>
                        迁移
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {tab === 'appearance' && <BackgroundSettingsPanel />}

            {tab === 'storage' && (
              <section className="settings-section">
                <div className="settings-panel-head">
                  <div>
                    <h2 className="settings-section-title">缓存</h2>
                    <p className="settings-hint">选择类型后，再勾选需要清理的具体书目或资源。</p>
                  </div>
                  <span className="settings-pill">{totalFiles} 个文件 · {humanBytes(total)}</span>
                </div>
                {loading ? <InlineLoading text="正在统计缓存…" /> : (
                  <div className="settings-list">
                    {stats.map((stat) => {
                      const kind = kindOf(stat);
                      return (
                        <div className="settings-list-row" key={stat.dir}>
                          <div className="settings-list-main">
                            <strong>{stat.name}</strong>
                            <span>{stat.files} 个文件</span>
                          </div>
                          <div className="settings-list-end">
                            <b>{humanBytes(stat.bytes)}</b>
                            <button
                              type="button"
                              className="settings-text-btn"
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
            )}

            {tab === 'device' && <DeviceRegistrationSettings />}
          </div>
        </div>
      </div>

      <Modal
        open={!!cacheKind}
        className="settings-modal"
        centered
        title={`清理${KIND_LABEL[cacheKind] || '缓存'}`}
        width={620}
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
            全选
          </Checkbox>
          <span>已选 {selectedKeys.size} 项 · {humanBytes(selectedBytes)}</span>
        </div>
        <p className="settings-modal-hint">
          默认不勾选任何内容。离线、正在播放或下载中的资源可能受保护。
        </p>
        {resourceLoading ? <InlineLoading text="正在读取资源…" /> : (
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
                    {item.files} 个文件 · {humanBytes(item.bytes)}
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
        className="settings-modal"
        centered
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
          把缓存复制到新目录，成功后切换并清理旧缓存；登录信息不受影响。
        </p>
        <input className="settings-dir-input" value={dirInput} onChange={(event) => setDirInput(event.target.value)} />
      </Modal>

    </ConfigProvider>
  );
}

export const settingsRoute = '/settings';
