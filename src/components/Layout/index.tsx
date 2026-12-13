import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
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
} from '@ant-design/icons';
import { useAccount } from '@/stores/account';
import { useBookshelf } from '@/stores/bookshelf';
import { useTheme, appearanceLabel } from '@/stores/theme';
import { useReader } from '@/stores/reader';
import { THEMES } from '@/components/Reader/options';
import type { Appearance, ReaderThemeId } from '@/types';
import AboutModal from '@/components/AboutModal';

const appearanceIcon = {
  system: <DesktopOutlined />,
  light: <SunOutlined />,
  dark: <MoonOutlined />,
};

const appearances: Appearance[] = ['system', 'light', 'dark'];

const navItems = [
  { to: '/', icon: <HomeOutlined />, label: '发现' },
  { to: '/search', icon: <SearchOutlined />, label: '搜索' },
  // 历史并进了书架页的选项卡，导航里不再单独占一项
  { to: '/bookshelf', icon: <BookOutlined />, label: '书架' },
];

export default function Layout() {
  const { user, ready, init, openLogin, logout } = useAccount();
  const { appearance, setAppearance } = useTheme();
  const readerTheme = useReader((s) => s.settings.theme);
  const [aboutOpen, setAboutOpen] = useState(false);

  const appearanceMenu: MenuProps = {
    selectable: true,
    selectedKeys: [`appearance:${appearance}`, `theme:${readerTheme}`],
    items: [
      {
        type: 'group',
        label: '外观',
        children: appearances.map((value) => ({
          key: `appearance:${value}`,
          icon: appearanceIcon[value],
          label: appearanceLabel[value],
        })),
      },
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
      if (key.startsWith('appearance:')) {
        void setAppearance(key.slice('appearance:'.length) as Appearance);
      } else if (key.startsWith('theme:')) {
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
