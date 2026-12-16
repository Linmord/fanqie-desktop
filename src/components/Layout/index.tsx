import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Avatar, Dropdown, Tooltip, type MenuProps } from 'antd';
import {
  HomeOutlined,
  SearchOutlined,
  BookOutlined,
  UserOutlined,
  DesktopOutlined,
  SunOutlined,
  MoonOutlined,
  GithubOutlined,
  SettingOutlined,
  HistoryOutlined,
  DownOutlined,
  AppstoreOutlined,
  CloseOutlined,
} from '@ant-design/icons';
import { useAccount } from '@/stores/account';
import { useBookshelf } from '@/stores/bookshelf';
import { useTheme, appearanceLabel } from '@/stores/theme';
import { useReader } from '@/stores/reader';
import { useRecentHistory } from '@/stores/recent';
import { useSidebarTabs, type SidebarTab, type SidebarTabKind } from '@/stores/tabs';
import { THEMES } from '@/components/Reader/options';
import type { ReaderThemeId } from '@/types';
import AboutModal from '@/components/AboutModal';
import DownloadTasks from '@/components/DownloadTasks';
import { useDramaDownloads } from '@/stores/dramaDownloads';
import { useAudioDownloads } from '@/stores/audioDownloads';
import { readLocalAudioHistory } from '@/services/audioLocal';
import { readLocalDramaHistory } from '@/services/dramaLocal';
import {
  collectRecent,
  RECENT_KINDS,
  RECENT_LABELS,
  recentProgressText,
  recentHref,
  recentTimeText,
  type RecentEntry,
} from '@/services/recent';

const appearanceIcon = {
  system: <DesktopOutlined />,
  light: <SunOutlined />,
  dark: <MoonOutlined />,
};

const navItems = [
  { to: '/', icon: <HomeOutlined />, label: '发现' },
  { to: '/search', icon: <SearchOutlined />, label: '搜索' },
  // 历史并进了书架页的选项卡，导航里不再单独占一项
  { to: '/bookshelf', icon: <BookOutlined />, label: '书架' },
];

const tabKindLabel: Record<SidebarTabKind, string> = {
  novel: '小说',
  comic: '漫画',
  drama: '短剧',
  audio: '听书',
};

const TAB_KINDS: SidebarTabKind[] = ['drama', 'novel', 'comic', 'audio'];

function tabOpenedText(at: number): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString()
    ? `今天 ${hm}`
    : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

export default function Layout() {
  const { user, ready, init, openLogin, logout } = useAccount();
  const { appearance } = useTheme();
  const readerTheme = useReader((s) => s.settings.theme);
  const shelfItems = useBookshelf((s) => s.items);
  const history = useRecentHistory((s) => s.history);
  const historyLoading = useRecentHistory((s) => s.loading);
  const historyError = useRecentHistory((s) => s.error);
  const refreshHistory = useRecentHistory((s) => s.refresh);
  const tabs = useSidebarTabs((s) => s.tabs);
  const closeSidebarTab = useSidebarTabs((s) => s.closeTab);
  const dramaAttention = useDramaDownloads((s) => s.attention);
  const audioAttention = useAudioDownloads((s) => s.attention);
  const downloadAttention = Math.max(dramaAttention, audioAttention);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [tabsOpen, setTabsOpen] = useState(
    () => !window.matchMedia('(max-width: 820px)').matches,
  );
  const nav = useNavigate();
  const location = useLocation();

  // 短剧/听书进度本来就在本地清单里，切回主框架时重读一次，侧栏才看得到最新进度
  const localDrama = useMemo(() => readLocalDramaHistory(), [location.pathname, recentOpen]);
  const localAudio = useMemo(() => readLocalAudioHistory(), [location.pathname, recentOpen]);
  const recent = useMemo(
    () => collectRecent(history, shelfItems, localDrama, localAudio),
    [history, shelfItems, localDrama, localAudio],
  );
  const recentTotal = RECENT_KINDS.reduce((sum, kind) => sum + recent[kind].length, 0);

  useEffect(() => {
    if (recentOpen) void refreshHistory();
  }, [recentOpen, refreshHistory, user]);

  useEffect(() => {
    if (!downloadAttention) return;
    setDownloadsOpen(true);
    setTabsOpen(false);
    setRecentOpen(false);
  }, [downloadAttention]);

  const openRecent = (entry: RecentEntry) => {
    nav(recentHref(entry));
    if (window.matchMedia('(max-width: 820px)').matches) setRecentOpen(false);
  };

  const openSidebarTab = (tab: SidebarTab) => {
    nav(tab.href);
    if (window.matchMedia('(max-width: 820px)').matches) setTabsOpen(false);
  };

  const appearanceMenu: MenuProps = {
    selectable: true,
    selectedKeys: [`theme:${readerTheme}`],
    items: [
      {
        type: 'group',
        label: '主题色',
        children: THEMES.map((theme) => ({
          key: `theme:${theme.value}`,
          label: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span
                aria-hidden
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: theme.swatch,
                  boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.12)',
                }}
              />
              {theme.label}
            </span>
          ),
        })),
      },
    ],
    onClick: ({ key }) => {
      if (key.startsWith('theme:')) {
        void useReader.getState().updateSettings({
          theme: key.slice('theme:'.length) as ReaderThemeId,
        });
      }
    },
  };

  // 启动时恢复登录态，再加载书架（登录了就顺带拉一次云书架）
  useEffect(() => {
    init().then(() => useBookshelf.getState().load());
  }, [init]);

  return (
    <>
      <aside className="sidebar">
        <nav className="sidebar-nav">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `sidebar-item${isActive ? ' active' : ''}`
              }
            >
              {item.icon}
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <section className={`sidebar-tabs${tabsOpen ? ' open' : ''}`} aria-label="打开的标签">
          <button
            type="button"
            className="sidebar-tabs-toggle"
            aria-expanded={tabsOpen}
            title="打开的标签"
            onClick={() => {
              if (window.matchMedia('(max-width: 820px)').matches) setRecentOpen(false);
              setDownloadsOpen(false);
              setTabsOpen((open) => !open);
            }}
          >
            <AppstoreOutlined />
            <span>打开的标签</span>
            {tabs.length > 0 && <span className="sidebar-tabs-count">{tabs.length}</span>}
            <DownOutlined className="sidebar-tabs-arrow" />
          </button>
          {tabsOpen && (
            <div className="sidebar-tabs-body">
              {tabs.length > 0 ? TAB_KINDS.map((kind) => {
                const list = tabs
                  .filter((tab) => tab.kind === kind)
                  .sort((a, b) => b.openedAt - a.openedAt);
                return (
                  <section className="sidebar-recent-group" key={kind}>
                    <h3 className="sidebar-recent-title">
                      {tabKindLabel[kind]}
                      <span>{list.length}</span>
                    </h3>
                    {list.length > 0 ? list.map((tab) => (
                      <div className="sidebar-tab-row" key={`${tab.kind}:${tab.bookId}`}>
                        <button
                          type="button"
                          className="sidebar-recent-item"
                          title={`${tab.title} · ${tabKindLabel[tab.kind]}`}
                          onClick={() => openSidebarTab(tab)}
                        >
                          <span className="sidebar-recent-cover" aria-hidden>
                            <span>{tab.title.slice(0, 1)}</span>
                            {tab.cover && (
                              <img
                                src={tab.cover}
                                alt=""
                                loading="lazy"
                                draggable={false}
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                              />
                            )}
                          </span>
                          <span className="sidebar-recent-meta">
                            <span className="sidebar-recent-name">{tab.title}</span>
                            <span className="sidebar-recent-sub">打开于 {tabOpenedText(tab.openedAt)}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="sidebar-tab-close"
                          title="关闭标签"
                          aria-label={`关闭 ${tab.title}`}
                          onClick={() => closeSidebarTab(tab.bookId, tab.kind)}
                        >
                          <CloseOutlined />
                        </button>
                      </div>
                    )) : (
                      <div className="sidebar-recent-empty">暂无{tabKindLabel[kind]}标签</div>
                    )}
                  </section>
                );
              }) : (
                <div className="sidebar-tabs-empty">打开小说、漫画、短剧或听书后会出现在这里</div>
              )}
            </div>
          )}
        </section>

        <DownloadTasks
          open={downloadsOpen}
          onOpen={() => {
            setDownloadsOpen(true);
            setTabsOpen(false);
            setRecentOpen(false);
          }}
          onToggle={() => {
            setDownloadsOpen((open) => {
              const next = !open;
              if (next) {
                setTabsOpen(false);
                setRecentOpen(false);
              }
              return next;
            });
          }}
        />

        <section className={`sidebar-recent${recentOpen ? ' open' : ''}`} aria-label="最近在看">
          <button
            type="button"
            className="sidebar-recent-toggle"
            aria-expanded={recentOpen}
            title="最近在看"
            onClick={() => {
              if (window.matchMedia('(max-width: 820px)').matches) setTabsOpen(false);
              setDownloadsOpen(false);
              setRecentOpen((open) => !open);
            }}
          >
            <HistoryOutlined />
            <span>最近在看</span>
            {recentTotal > 0 && <span className="sidebar-recent-count">{recentTotal}</span>}
            <DownOutlined className="sidebar-recent-arrow" />
          </button>
          {recentOpen && (
            <div className="sidebar-recent-body">
              {RECENT_KINDS.map((kind) => {
                const items = recent[kind];
                return (
                  <section className="sidebar-recent-group" key={kind}>
                    <h3 className="sidebar-recent-title">
                      {RECENT_LABELS[kind]}
                      <span>{items.length}</span>
                    </h3>
                    {items.length > 0 ? items.slice(0, 5).map((entry) => (
                      <button
                        type="button"
                        className="sidebar-recent-item"
                        key={entry.item.book.id}
                        title={`${entry.item.book.title} · ${recentProgressText(entry)}`}
                        onClick={() => openRecent(entry)}
                      >
                        <span className="sidebar-recent-cover" aria-hidden>
                          <span>{entry.item.book.title.slice(0, 1) || '书'}</span>
                          {entry.item.book.cover && (
                            <img
                              src={entry.item.book.cover}
                              alt=""
                              loading="lazy"
                              draggable={false}
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                            />
                          )}
                        </span>
                        <span className="sidebar-recent-meta">
                          <span className="sidebar-recent-name">{entry.item.book.title}</span>
                          <span className="sidebar-recent-sub">
                            {recentProgressText(entry)}
                            {entry.at > 0 && ` · ${recentTimeText(entry.item.updatedAt)}`}
                          </span>
                        </span>
                      </button>
                    )) : (
                      <div className="sidebar-recent-empty">
                        {historyLoading ? '读取中…' : `暂无${RECENT_LABELS[kind]}记录`}
                      </div>
                    )}
                  </section>
                );
              })}
              {historyError && <div className="sidebar-recent-error">{historyError}</div>}
              <button
                type="button"
                className="sidebar-recent-all"
                onClick={() => nav('/bookshelf?tab=history')}
              >
                查看全部历史
              </button>
            </div>
          )}
        </section>

        <div className="sidebar-account">
          {ready && (user ? (
            <Dropdown
              trigger={['click']}
              placement="topLeft"
              menu={{
                items: [{ key: 'logout', label: '退出登录' }],
                onClick: async () => {
                  await logout();
                  useBookshelf.getState().load();
                },
              }}
            >
              <button className="account-btn">
                <Avatar size={28} src={user.avatar || undefined} icon={<UserOutlined />} />
                <span className="account-name">{user.name}</span>
                {user.isVip && <span className="vip-badge">VIP</span>}
              </button>
            </Dropdown>
          ) : (
            <button className="account-btn" onClick={openLogin}>
              <Avatar size={28} icon={<UserOutlined />} />
              <span className="account-name">登录番茄账号</span>
            </button>
          ))}
          <Dropdown trigger={['click']} placement="top" menu={appearanceMenu}>
            <button className="appearance-btn" title={`外观：${appearanceLabel[appearance]}`}>
              {appearanceIcon[appearance]}
            </button>
          </Dropdown>
          <Tooltip title="开源与关于" placement="top">
            <button className="appearance-btn" onClick={() => setAboutOpen(true)}>
              <GithubOutlined />
            </button>
          </Tooltip>
          <button className="appearance-btn" onClick={() => nav('/settings')} title="设置">
            <SettingOutlined />
          </button>
        </div>
      </aside>
      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <div className="titlebar-drag" />
      <main className="content">
        <Outlet />
      </main>
    </>
  );
}
