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
  DownloadOutlined,
  UserAddOutlined,
  LogoutOutlined,
  SwapOutlined,
  CheckOutlined,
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
import { readLocalAudioHistory } from '@/services/audioLocal';
import { readLocalDramaHistory } from '@/services/dramaLocal';
import {
  collectRecent,
  RECENT_LABELS,
  recentProgressText,
  recentHref,
  recentTimeText,
  type RecentEntry,
} from '@/services/recent';
import { toastError, toastInfo, toastOk } from '@/utils/toast';
import { imageSrc } from '@/utils/image';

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
  { to: '/downloads', icon: <DownloadOutlined />, label: '下载' },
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
  const {
    user,
    accounts,
    currentAccountId,
    ready,
    init,
    openLogin,
    switchAccount,
    removeAccount,
  } = useAccount();
  const { appearance } = useTheme();
  const readerTheme = useReader((s) => s.settings.theme);
  const shelfItems = useBookshelf((s) => s.items);
  const history = useRecentHistory((s) => s.history);
  const historyLoading = useRecentHistory((s) => s.loading);
  const historyError = useRecentHistory((s) => s.error);
  const refreshHistory = useRecentHistory((s) => s.refresh);
  const tabs = useSidebarTabs((s) => s.tabs);
  const closeSidebarTab = useSidebarTabs((s) => s.closeTab);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [accountBusy, setAccountBusy] = useState('');
  const [tabsOpen, setTabsOpen] = useState(
    () => !window.matchMedia('(max-width: 820px)').matches,
  );
  const nav = useNavigate();
  const location = useLocation();

  // 短剧/听书进度本来就在本地清单里，切回主框架时重读一次，侧栏才看得到最新进度
  const localDrama = useMemo(
    () => readLocalDramaHistory(),
    [location.pathname, recentOpen, currentAccountId],
  );
  const localAudio = useMemo(
    () => readLocalAudioHistory(),
    [location.pathname, recentOpen, currentAccountId],
  );
  const recent = useMemo(
    () => collectRecent(history, shelfItems, localDrama, localAudio),
    [history, shelfItems, localDrama, localAudio],
  );
  const recentTotal = recent.length;

  useEffect(() => {
    if (recentOpen) void refreshHistory();
  }, [recentOpen, refreshHistory, user, currentAccountId]);

  // 宽屏时「打开的标签」是内联列表；跨到窄屏折叠档会变成 fixed 浮层，
  // 收窄瞬间自动收起，避免浮层突然盖住页面。
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 820px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      setTabsOpen(false);
      setRecentOpen(false);
      setDownloadsOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // 窄屏折叠侧栏的弹层：点侧栏以外任意区域收起，不挡住播放器/页面。
  useEffect(() => {
    if (!tabsOpen && !recentOpen && !downloadsOpen) return undefined;
    if (!window.matchMedia('(max-width: 820px)').matches) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.sidebar')) return;
      setTabsOpen(false);
      setRecentOpen(false);
      setDownloadsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [tabsOpen, recentOpen, downloadsOpen]);

  const openRecent = (entry: RecentEntry) => {
    nav(recentHref(entry));
    if (window.matchMedia('(max-width: 820px)').matches) setRecentOpen(false);
  };

  const openSidebarTab = (tab: SidebarTab) => {
    let href = tab.href;
    if (tab.kind === 'audio') {
      const [path, query = ''] = href.split('?');
      const params = new URLSearchParams(query);
      params.set('listen', '1');
      href = `${path}?${params.toString()}`;
    }
    nav(href);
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

  const accountItems: MenuProps['items'] = [
    ...accounts.map((account) => ({
      key: `switch:${account.id}`,
      disabled: !!accountBusy,
      label: (
        <span className={`account-menu-option${account.current ? ' current' : ''}`}>
          <Avatar
            size={28}
            src={account.avatar || undefined}
            icon={<UserOutlined />}
          />
          <span className="account-menu-copy">
            <span className="account-menu-name">
              <span className="account-menu-name-text">{account.name}</span>
              {account.isVip && <i className="vip-badge">VIP</i>}
            </span>
            {!account.current && (
              <span className="account-menu-meta">
                {account.deviceId ? `设备 ${account.deviceId.slice(-6)}` : '未分配设备'}
              </span>
            )}
          </span>
          {account.current && <CheckOutlined className="account-menu-check" />}
        </span>
      ),
    })),
    ...(accounts.length > 0 ? [{ type: 'divider' as const }] : []),
    {
      key: 'add',
      icon: <UserAddOutlined />,
      label: '添加账号',
      disabled: !!accountBusy,
    },
    ...(user ? [{
      key: 'logout',
      icon: <LogoutOutlined />,
      label: '退出当前账号',
      danger: true,
      disabled: !!accountBusy,
    }] : []),
  ];

  const accountMenu: MenuProps = {
    items: accountItems,
    onClick: ({ key }) => {
      if (key === 'add') {
        openLogin();
        return;
      }
      if (key === 'logout') {
        const current = accounts.find((account) => account.current);
        if (!current) return;
        const question = accounts.length > 1
          ? `确定退出“${current.name}”？将自动切换到下一个已登录账号。`
          : `确定退出“${current.name}”？`;
        if (!window.confirm(question)) return;
        setAccountBusy('logout');
        void (async () => {
          try {
            const next = await removeAccount(current.id);
            useBookshelf.setState({ items: [], loading: true });
            useRecentHistory.getState().resetForAccount();
            setAccountBusy('');
            const active = next.find((account) => account.current);
            toastOk(active ? `已切换到 ${active.name}` : '已退出当前账号');
            void useBookshelf.getState().load(true).catch(() => undefined);
            void useRecentHistory.getState().refresh(true);
          } catch (err) {
            toastError(err, '退出账号失败');
            setAccountBusy('');
          }
        })();
        return;
      }
      if (!key.startsWith('switch:')) return;
      const accountId = key.slice('switch:'.length);
      if (accounts.find((account) => account.current)?.id === accountId) return;
      setAccountBusy(accountId);
      void (async () => {
        try {
          const switched = await switchAccount(accountId);
          useBookshelf.setState({ items: [], loading: true });
          useRecentHistory.getState().resetForAccount();
          setAccountBusy('');
          if (switched.deviceWarning) toastInfo(switched.deviceWarning);
          else toastOk(`已切换到 ${switched.name}`);
          void useBookshelf.getState().load(true).catch(() => undefined);
          void useRecentHistory.getState().refresh(true);
        } catch (err) {
          toastError(err, '切换账号失败');
          setAccountBusy('');
        }
      })();
    },
  };

  // 启动时恢复登录态，再加载书架（登录了就顺带拉一次云书架）
  useEffect(() => {
    void init().then(() => {
      useRecentHistory.getState().resetForAccount();
      return useBookshelf.getState().load();
    });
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
              const next = !tabsOpen;
              setDownloadsOpen(false);
              if (next) setRecentOpen(false);
              setTabsOpen(next);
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
                                src={imageSrc(tab.cover)}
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
              const next = !recentOpen;
              setDownloadsOpen(false);
              if (next) setTabsOpen(false);
              setRecentOpen(next);
            }}
          >
            <HistoryOutlined />
            <span>最近在看</span>
            {recentTotal > 0 && <span className="sidebar-recent-count">{recentTotal}</span>}
            <DownOutlined className="sidebar-recent-arrow" />
          </button>
          {recentOpen && (
            <div className="sidebar-recent-body">
              {recent.length > 0 ? recent.map((entry) => {
                const kindLabel = RECENT_LABELS[entry.kind];
                return (
                  <button
                    type="button"
                    className="sidebar-recent-item"
                    key={`${entry.kind}:${entry.item.book.id}`}
                    title={`${entry.item.book.title} · ${kindLabel} · ${recentProgressText(entry)}`}
                    onClick={() => openRecent(entry)}
                  >
                    <span className="sidebar-recent-cover" aria-hidden>
                      <span>{entry.item.book.title.slice(0, 1) || '书'}</span>
                      {entry.item.book.cover && (
                        <img
                          src={imageSrc(entry.item.book.cover)}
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
                      <span className="sidebar-recent-name-row">
                        <span className="sidebar-recent-name">{entry.item.book.title}</span>
                        <i className={`sidebar-recent-kind sidebar-recent-kind-${entry.kind}`}>{kindLabel}</i>
                      </span>
                      <span className="sidebar-recent-sub">
                        {recentProgressText(entry)}
                        {entry.at > 0 && ` · ${recentTimeText(entry.item.updatedAt)}`}
                      </span>
                    </span>
                  </button>
                );
              }) : (
                <div className="sidebar-recent-empty">
                  {historyLoading ? '读取中…' : '暂无最近浏览记录'}
                </div>
              )}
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
              menu={accountMenu}
              overlayClassName="account-dropdown"
            >
              <button
                className="account-btn"
                aria-busy={!!accountBusy}
                title={`${user.name}${accounts.length > 1 ? ` · ${accounts.length} 个账号` : ''}`}
              >
                <Avatar size={28} src={user.avatar || undefined} icon={<UserOutlined />} />
                <span className="account-name">
                  {accountBusy && accountBusy !== 'logout' ? '切换中…' : user.name}
                </span>
                {user.isVip && <span className="vip-badge">VIP</span>}
                <SwapOutlined className="account-switch-icon" />
              </button>
            </Dropdown>
          ) : (
            <button className="account-btn" onClick={openLogin}>
              <Avatar size={28} icon={<UserOutlined />} />
              <span className="account-name">登录番茄账号</span>
            </button>
          ))}
          <div className="sidebar-account-tools">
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
