# 漫画阅读实现说明

面向改动者。讲清楚一条漫画从头到尾是怎么变成屏幕上的图的，以及几个容易踩的地方。
网关侧的解析与取图见 [fanqie-go README](https://github.com/Linmord/fanqie-go#漫画)。

## 一条链路

```
bookDetail  ──> comic / comicLayout     ← 这本书是不是漫画、允许哪几种翻页
chapterContent ──> images[]             ← 本章有哪几张图（md5 / 地址 / 宽高）
ComicView   ──> comicSrc(im)            ← 决定每张图从哪个地址读
```

- `src/pages/Reader/index.tsx` 拉详情、判定、拼连读条、接章裁章、记住位置。
- `src/components/Reader/ComicView.tsx` 只负责把一条图流画出来，不碰网络。
- `comicSrc()`：本地有这个 md5 就读 `/offline-img/<md5>`，否则读 `/comic-img/<md5>`。
  两者都由网关吐**已经解好的明文**，前端永远不直接连上游 CDN —— 番茄自有漫画的图
  在 CDN 上是密文，直连只会拿到一张打不开的图，用户看到的就是空白。
  只有连 md5 都没有的老数据才退回 `im.url`。

## 判定与能力

```ts
const isComic = !!comicInfo?.comic || comicImages.length > 0;
const comicPaged = isComic && canTurnPages(comicImages, comicInfo?.layout);
const comicMode = comicPaged ? settings.comicMode : 'vertical';
```

- `comicInfo` 来自书籍详情，**比正文更准**；正文里出现图片是给老服务端的兜底。
- `canTurnPages()`：`layout === 'all'` 全允许，`'vertical'` 只留上下，
  没有这个字段时按图片高宽比兜底（全是高/宽 > 2 的长条漫就只给上下）。
- 只能上下排版的书，设置面板里的「翻页」一行只显示「上下」，另外两个按钮不渲染。
- 「宽度」只在上下模式可调（长条漫才吃这个值）。左右排版一屏一图、高度顶满视口，宽度由画面比例定死，那一行按钮置灰。

## 三种翻页

| 模式 | 排布 | 手势 | 页码 |
|---|---|---|---|
| 上下 `vertical` | 竖向长条，滚轮 / 触摸上下滑 | 滚到底就接着滑进下一话 | 右下角 |
| 日漫 `manga` | 左右并排，下一页在左（从右往左读） | 手指**向右**拨看下一张 | 右下角 |
| 普通 `normal` | 左右并排，下一页在右 | 手指**向左**拨看下一张 | 右下角 |

左右两种模式共用 `PagedComic`，只靠 `nextSide` 决定下一页在哪一侧：

```ts
const nextSide = mode === 'manga' ? -1 : 1;   // 下一页在轨道哪一侧
const swipeSign = -nextSide;                  // 位移乘上它为正 = 想翻下一页
```

排版**不是**一格一屏。一格一屏的话竖版漫画在宽屏上左右各留几百像素空白，
相邻两页中间能空出一整屏。现在每格宽度 = 图片的真实显示宽度，几格紧挨着排：

```ts
// 平移量 = 半屏 -（左侧各格宽度之和 + 当前页半宽），让中间那格落在容器中心
const base = geo.cw / 2 - (before + curW / 2);
// 两页中心之间的距离
const step = (curW + nbW) / 2 + COMIC_GAP;
```

`COMIC_GAP = 0`、`COMIC_TURN_MS = 340`。手划松手、方向键、自动阅读走的都是同一个
`turn()`，节奏才一致：先带着动画滑到隔壁那张，到位后再落页码、偏移归零
（落页码那一帧必须关掉过渡，否则会看到它往回弹）。

每格宽度靠 `measure()` 现量（`getBoundingClientRect().width`），
换页 / 换宽度 / 图片加载完 / 容器尺寸变化（`ResizeObserver`）都要重量一遍。

### 轨道只铺 5 格，预载不进 DOM

`RENDER_SIDE = 2` → `RENDER_CELLS = 5`（当前页 + 左右各 2 张），**固定**。

早期版本按设置里的「预载」铺格子，预载 30 张时轨道上有 61 格、总宽 15000px 以上。
这些格子全在同一个合成层里，一旦越过显卡纹理上限，浏览器每次翻页都要重画整层，
屏上就闪一下白——预载开越大越明显。

现在多出来的预载只走 `new Image()` 预热（`p.decoding = 'async'`），图进浏览器缓存
但不进 DOM，滑到它时不会白，合成层宽度恒定为 5 格。`preload` 因此只影响
「提前拉多少张」和页面接章的提前量，不影响布局。

## 跨章连读

以前一屏只放「当前章」的图，滑到章末就得整章换掉，于是画面闪回下一话的第一张。
现在把已就绪的几章拼成一条 `comicPages`：

```ts
const comicPages = useMemo(() => {
  // 每个 segment 的图 flatMap 成 { key: chapterId + ':' + i, chapterId, page, total, im }
}, [segments]);
```

三个配套约束：

1. **位置记「章 + 章内第几页」，不记连读条下标。** 接章、裁章都会让整条长度变化，
   同一张图的下标会整体平移，记下标的话平移一发生画面就被甩回最前面。
   `comicIndex` 每次用 `comicPos` 现算。
2. **上下模式换章不能把 scrollTop 推回 0。** `VerticalStrip` 用「视口顶部那张图离容器顶
   多远」当锚点，内容在上下两头增删时把 `scrollTop` 补回去，看起来就像没动过。
3. **换个方向来的 index 要区别对待。** 锚点还原是「内容变了别乱动」，可上一章 / 下一章 /
   目录跳章是「外面让我去别处」——条上的内容一个字没变，锚点一还原则画面纹丝不动，
   按钮看着就像没反应。所以 `VerticalStrip` 记着「上一次是我自己滚出来的哪一页」
   （`reportedKeyRef`）：外面给的 index 落在别的页上就滚过去（滚「块」不是「图」，
   跨章那句章节标题才会露出来），否则才走锚点还原。
   父级同时要传 `settled`——点了下一章但那话还在下载、压根没进条时，`comicIndex` 只能
   退到条的一端，那不是用户想去的位置，这种时候不许滚，等目标话真进条了再滚。

快到条尾会提前 `appendNext()`、靠近条头会 `prependPrev()`，所以正常一直滑是接得上的；
条上真的没有了才 `onMore(dir)` 去接更多章。

## 自动阅读

`useAutoRead()` 漫画和小说共用一套，优先级：

```
onStep（排版组件推一步） > onNextPage（翻一页） > 上下滚一屏
```

- 漫画把 `advanceRef` 挂到排版组件上：上下模式滚到**下一张图的开头**（一步正好停在一张图
  上，不会把一张图拦腰截断），左右模式走一次完整的 `turn()` 动画。返回 `false` 表示条到头。
- 小说滚动模式滚 `0.9` 屏而不是整屏，留一点上文。接章走网络，一拍内没到货是常事，
  所以「到底」要连续两拍确认才判全文结束，否则会把自动阅读误关。
- 速度是「每步停留多久」，`AUTO_READ = { min: 800, max: 8000, step: 200 }`，
  滑杆 `reverse`（往右越慢）。`dwellMs` 一变就重建定时器，拖动立刻生效，值存在设置里。
- 用户自己滚轮 / 滑动 / 按方向键时由页面暂停，hook 不掺和。

开关在底部导航条最左边（`reader-nav button.reader-auto`，播放/暂停一个按钮，跑起来变实心），
速度只在右上角设置面板里调——早期那版单独浮了一条 `AutoBar` 压着画面，速度既然已经在设置里，
就把开关并进了底部导航，少一层浮层（`AutoBar` 已在 1.3.0 删除）。

## 位置记忆

- 章内页码：`comicCurPage` 一变就写 `posRef`，600 ms 防抖后 `savePosition()`。
- 地址栏：当前章和 URL 里的章不一致时 `nav('/reader/<bookId>/<currentId>', { replace: true })`，
  刷新能落回同一话；初始化时如果 store 里已经打开的就是这一章，就不要再拉目录
  （否则跨章连读会被自己写回去的地址打断）。

## 角标

书架、历史、离线三处的封面都走 `comic-badge`（左上角一个「漫」字），
判据来自网关给的 `book.comic`，前端不自己猜。离线角标在右上角，两者不冲突。

## 取图失败

`ComicPage` 挂 `onError` 就换成一块可点的方块（「第 N 页没取到」），点一下
`retry(currentId)` 重拉本章正文——加密章缺密钥时这是唯一的补救路径
（老版本落的缓存正是这种形态）。
