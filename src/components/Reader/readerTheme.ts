import type { CSSProperties } from 'react';
import { theme as antdTheme, type ThemeConfig } from 'antd';
import type { ReaderThemeId } from '@/types';

const FONT_SANS = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
const FONT_SERIF = "Georgia, 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', serif";

interface ReaderThemePalette {
  '--bg-primary': string;
  '--bg-secondary': string;
  '--bg-card': string;
  '--text-primary': string;
  '--text-secondary': string;
  '--accent': string;
  '--accent-hover': string;
  '--accent-soft': string;
  '--on-accent': string;
  '--border': string;
  '--hover-bg': string;
  '--active-bg': string;
  '--danger': string;
  '--font-sans': string;
  '--font-serif': string;
  colorScheme: 'light' | 'dark';
}

export type ReaderThemeStyle = CSSProperties & ReaderThemePalette & {
  themeName?: Exclude<ReaderThemeId, 'auto'>;
};

const LIGHT: ReaderThemePalette = {
  '--bg-primary': '#FAF9F5',
  '--bg-secondary': '#F0EEE6',
  '--bg-card': '#E8E6DC',
  '--text-primary': '#3D3929',
  '--text-secondary': '#78766D',
  '--accent': '#C96442',
  '--accent-hover': '#B4583A',
  '--accent-soft': 'rgba(201, 100, 66, 0.12)',
  '--on-accent': '#FFFFFF',
  '--border': '#E3E0D5',
  '--hover-bg': 'rgba(61, 57, 41, 0.05)',
  '--active-bg': 'rgba(61, 57, 41, 0.08)',
  '--danger': '#B5412F',
  '--font-sans': FONT_SANS,
  '--font-serif': FONT_SERIF,
  colorScheme: 'light',
};

const DARK: ReaderThemePalette = {
  '--bg-primary': '#262624',
  '--bg-secondary': '#1F1E1D',
  '--bg-card': '#30302E',
  '--text-primary': '#E8E6DC',
  '--text-secondary': '#9C9A92',
  '--accent': '#D97757',
  '--accent-hover': '#E38A6D',
  '--accent-soft': 'rgba(217, 119, 87, 0.16)',
  '--on-accent': '#FFFFFF',
  '--border': '#3A3936',
  '--hover-bg': 'rgba(255, 255, 255, 0.05)',
  '--active-bg': 'rgba(255, 255, 255, 0.08)',
  '--danger': '#E5796A',
  '--font-sans': FONT_SANS,
  '--font-serif': FONT_SERIF,
  colorScheme: 'dark',
};

const OVERRIDES: Partial<Record<Exclude<ReaderThemeId, 'auto'>, Partial<ReaderThemePalette>>> = {
  paper: {
    '--bg-primary': '#F0EEE6',
    '--bg-secondary': '#E8E5DA',
    '--border': '#DCD8CB',
  },
  sepia: {
    '--bg-primary': '#F4ECD8',
    '--bg-secondary': '#EADFC6',
    '--bg-card': '#E2D5B8',
    '--text-primary': '#5B4636',
    '--text-secondary': '#7A6553',
    '--border': '#DDCFAF',
    '--accent': '#A25E2E',
    '--accent-hover': '#8C4F26',
    '--accent-soft': 'rgba(162, 94, 46, 0.14)',
  },
  green: {
    '--bg-primary': '#CCE8CF',
    '--bg-secondary': '#BCDCC0',
    '--bg-card': '#B0D2B4',
    '--text-primary': '#2E3B2F',
    '--text-secondary': '#5A6B5B',
    '--border': '#ABCDAF',
    '--accent': '#3F7D4E',
    '--accent-hover': '#346A41',
    '--accent-soft': 'rgba(63, 125, 78, 0.14)',
  },
  mist: {
    '--bg-primary': '#DCE4EC',
    '--bg-secondary': '#CED8E2',
    '--bg-card': '#C2CDD9',
    '--text-primary': '#2F3A45',
    '--text-secondary': '#5E6A76',
    '--border': '#BDC9D5',
    '--accent': '#3F6FA0',
    '--accent-hover': '#345D87',
    '--accent-soft': 'rgba(63, 111, 160, 0.14)',
  },
  ink: {
    '--bg-primary': '#000000',
    '--bg-secondary': '#0D0D0D',
    '--bg-card': '#1A1A1A',
    '--text-primary': '#B8B6AE',
    '--text-secondary': '#7A7872',
    '--border': '#262626',
    '--accent': '#8FA9C4',
    '--accent-hover': '#A7BFD8',
    '--accent-soft': 'rgba(143, 169, 196, 0.18)',
    '--on-accent': '#0D0D0D',
  },
};

/** 解析阅读器主题，并把 index.css 的变量映射成可直接挂到 portal 根节点的内联样式 */
export function readerThemeVars(theme: ReaderThemeId, appDark: boolean): ReaderThemeStyle {
  const resolved = theme === 'auto' ? (appDark ? 'night' : 'ivory') : theme;
  const base = resolved === 'night' || resolved === 'ink' ? DARK : LIGHT;
  return { ...base, ...OVERRIDES[resolved], themeName: resolved };
}

export function readerAntdTheme(style: ReaderThemeStyle): ThemeConfig {
  return {
    algorithm: style.colorScheme === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: style['--accent'],
      colorPrimaryHover: style['--accent-hover'],
      colorPrimaryActive: style['--accent-hover'],
      colorPrimaryBg: style['--accent-soft'],
      colorPrimaryBorder: style['--accent'],
      colorInfo: style['--accent'],
      colorError: style['--danger'],
      colorLink: style['--accent'],
      colorLinkHover: style['--accent-hover'],
      colorText: style['--text-primary'],
      colorTextHeading: style['--text-primary'],
      colorTextSecondary: style['--text-secondary'],
      colorTextTertiary: style['--text-secondary'],
      colorTextQuaternary: style['--text-secondary'],
      colorTextPlaceholder: style['--text-secondary'],
      colorTextLightSolid: style['--on-accent'],
      colorIcon: style['--text-secondary'],
      colorIconHover: style['--text-primary'],
      colorBgBase: style['--bg-primary'],
      colorBgLayout: style['--bg-primary'],
      colorBgContainer: style['--bg-secondary'],
      colorBorder: style['--border'],
      colorBorderSecondary: style['--border'],
      colorSplit: style['--border'],
      colorFillTertiary: style['--hover-bg'],
      colorFillQuaternary: style['--active-bg'],
      controlItemBgHover: style['--hover-bg'],
      controlItemBgActive: style['--accent-soft'],
      borderRadius: 8,
    },
    components: {
      Slider: {
        railBg: style['--bg-card'],
        railHoverBg: style['--active-bg'],
        trackBg: style['--accent'],
        trackHoverBg: style['--accent-hover'],
        handleColor: style['--accent'],
        handleActiveColor: style['--accent-hover'],
        handleActiveOutlineColor: style['--accent-soft'],
        dotActiveBorderColor: style['--accent'],
        trackBgDisabled: style['--border'],
        handleColorDisabled: style['--text-secondary'],
      },
      Select: {
        selectorBg: style['--bg-secondary'],
        optionSelectedColor: style['--accent'],
        optionSelectedBg: style['--accent-soft'],
        optionActiveBg: style['--hover-bg'],
        hoverBorderColor: style['--accent'],
        activeBorderColor: style['--accent'],
        activeOutlineColor: style['--accent-soft'],
      },
      Segmented: {
        itemColor: style['--text-primary'],
        itemHoverColor: style['--text-primary'],
        itemHoverBg: style['--hover-bg'],
        itemActiveBg: style['--active-bg'],
        itemSelectedBg: style['--accent-soft'],
        itemSelectedColor: style['--accent'],
        trackBg: style['--hover-bg'],
      },
      Input: {
        hoverBorderColor: style['--accent'],
        activeBorderColor: style['--accent'],
        hoverBg: style['--bg-secondary'],
        activeBg: style['--bg-secondary'],
        activeShadow: `0 0 0 2px ${style['--accent-soft']}`,
      },
      Button: {
        primaryColor: style['--on-accent'],
        solidTextColor: style['--on-accent'],
        primaryShadow: 'none',
        defaultBg: style['--bg-secondary'],
        defaultColor: style['--text-primary'],
        defaultBorderColor: style['--border'],
        defaultHoverBg: style['--hover-bg'],
        defaultHoverColor: style['--text-primary'],
        defaultHoverBorderColor: style['--accent'],
        defaultActiveBg: style['--active-bg'],
        defaultActiveColor: style['--text-primary'],
        defaultActiveBorderColor: style['--accent'],
      },
    },
  };
}

export function readerPopupStyle(style: ReaderThemeStyle): CSSProperties {
  return {
    ...style,
    background: style['--bg-secondary'],
    color: style['--text-primary'],
    border: `1px solid ${style['--border']}`,
  };
}
