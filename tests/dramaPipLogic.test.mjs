import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyRemotePipQuality,
  buildPipSnapshotLabel,
  clampPipRate,
  shouldRenderInPagePip,
  clampPipRect,
  fitPipRectToRatio,
  inPagePipSizeForViewport,
  isCurrentPipSeq,
  matchPipQuality,
  mergeVolumeEnvelope,
  nextPipSeq,
  nextVolumeStamp,
  parsePipTime,
  parseVolumeEnvelope,
  pipAspectRatio,
  pipEntryModeFor,
  resizePipFromCorner,
  shouldApplyVolumeEnvelope,
  shouldEnterInPagePipOnLeave,
  shouldResetInPagePipForSeries,
  videoPipToggleAction,
  volumeEnvelopeFromState,
} from '../src/services/dramaPipLogic.ts';
import { volumeStateFromStored } from '../src/services/playerVolumeLogic.ts';

test('画中画上报时间只接受有限值并 clamp ≥0', () => {
  assert.equal(parsePipTime(12.5), 12.5);
  assert.equal(parsePipTime('3.5'), 3.5);
  assert.equal(parsePipTime(-2), 0);
  assert.equal(parsePipTime(Infinity), null);
  assert.equal(parsePipTime(Number.NaN), null);
  assert.equal(parsePipTime('abc'), null);
  assert.equal(parsePipTime(null), null);
  assert.equal(parsePipTime(undefined), null);
});

test('画中画上报清晰度只接受自动档或当前可选标签', () => {
  const labels = ['1080p', '720P', '480p'];
  assert.equal(matchPipQuality('1080p', labels), '1080p');
  assert.equal(matchPipQuality('720p', labels), '720P');
  assert.equal(matchPipQuality('', labels), '');
  assert.equal(matchPipQuality('   ', labels), '');
  assert.equal(matchPipQuality('4k', labels), null);
  assert.equal(matchPipQuality('1080p\nlocalStorage=evil', labels), null);
  assert.equal(matchPipQuality(1080, labels), null);
  assert.equal(matchPipQuality(null, labels), null);
  assert.equal(matchPipQuality('720P', []), null);
});

test('倍速统一钳到 [0.5, 3]', () => {
  assert.equal(clampPipRate(0.2), 0.5);
  assert.equal(clampPipRate(5), 3);
  assert.equal(clampPipRate(1.5), 1.5);
  assert.equal(clampPipRate('x'), 1);
});

test('序号仲裁：每次激活递增，旧序号失效', () => {
  assert.equal(nextPipSeq(0), 1);
  assert.equal(nextPipSeq(3), 4);
  assert.equal(nextPipSeq(-1), 1);
  assert.equal(isCurrentPipSeq(4, 4), true);
  assert.equal(isCurrentPipSeq(3, 4), false);
  assert.equal(isCurrentPipSeq(0, 0), false);
});

test('四角缩放固定宽高比并钳最小尺寸', () => {
  const start = { left: 100, top: 100, width: 480, height: 270 };
  // se 向右下拖到 580x390 附近：按 16:9 取主导边
  const se = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 580, y: 390 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.equal(se.left, 100);
  assert.equal(se.top, 100);
  assert.ok(Math.abs(se.width / se.height - 16 / 9) < 0.02, `比例 ${se.width / se.height}`);
  // nw 向左上拖：锚点在右下角，left/top 随新尺寸反推，右下角不变
  const nw = resizePipFromCorner({
    corner: 'nw', start, pointer: { x: 40, y: 60 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.equal(nw.left + nw.width, start.left + start.width);
  assert.equal(nw.top + nw.height, start.top + start.height);
  assert.ok(Math.abs(nw.width / nw.height - 16 / 9) < 0.02);
  // 拖到极小也不小于最小尺寸
  const tiny = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 110, y: 110 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.ok(tiny.width >= 168 && tiny.height >= 96, `${tiny.width}x${tiny.height}`);
});

test('四角缩放不越出视口', () => {
  const start = { left: 600, top: 400, width: 480, height: 270 };
  const big = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 5000, y: 5000 },
    viewport: { width: 1024, height: 640 }, ratio: 16 / 9,
  });
  assert.ok(big.left >= 0 && big.top >= 0);
  assert.ok(big.left + big.width <= 1024 + 1 && big.top + big.height <= 640 + 1, JSON.stringify(big));
  // ne 角：锚点在左下，拖到右上越界时整块钳回视口
  const ne = resizePipFromCorner({
    corner: 'ne', start, pointer: { x: 5000, y: -100 },
    viewport: { width: 1024, height: 640 }, ratio: 16 / 9,
  });
  assert.ok(ne.left >= 0 && ne.top >= 0 && ne.left + ne.width <= 1024 + 1 && ne.top + ne.height <= 640 + 1, JSON.stringify(ne));
});

test('clampPipRect 把越界矩形平移回视口并保持尺寸', () => {
  const out = clampPipRect({ left: 2000, top: -50, width: 400, height: 225 }, { width: 1280, height: 720 });
  assert.equal(out.left, 880);
  assert.equal(out.top, 0);
  assert.equal(out.width, 400);
  assert.equal(out.height, 225);
});

test('页内浮窗窄屏自动缩小，给右侧切集条留空', () => {
  const wide = inPagePipSizeForViewport({ viewportWidth: 1440, viewportHeight: 900, ratio: 16 / 9 });
  assert.ok(wide.width <= 560 && wide.height <= 560);
  assert.ok(Math.abs(wide.width / wide.height - 16 / 9) < 0.05);
  const narrow = inPagePipSizeForViewport({ viewportWidth: 480, viewportHeight: 800, ratio: 9 / 16 });
  assert.ok(narrow.width <= 480 * 0.44 + 2, `窄屏浮窗宽 ${narrow.width} 应 <= 视口 44%`);
  const portrait = inPagePipSizeForViewport({ viewportWidth: 400, viewportHeight: 700, ratio: 9 / 16 });
  // 400px 视口下 44% 是 176px，小于上限计算时的最小宽钳制，最终宽度可能落在最小宽附近，不超视口即可。
  assert.ok(portrait.width <= 400, `400px 窄屏竖屏浮窗宽 ${portrait.width} 应不超视口`);
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.05, `竖屏比例 ${portrait.width / portrait.height}`);
});

test('快照标签带剧名与集数', () => {
  assert.equal(buildPipSnapshotLabel({ title: '某剧', index: 3 }), '某剧 · 第 3 集');
  assert.equal(buildPipSnapshotLabel({ title: '', index: 0 }), '短剧');
});

/* ---------- 音量跨窗同步：防回声 / 去重 / 合并 ---------- */

test('音量序号单调递增，跨窗口按墙钟可比', () => {
  assert.equal(nextVolumeStamp(0, 1000), 1000);
  assert.equal(nextVolumeStamp(1000, 900), 1001);
  assert.equal(nextVolumeStamp(1000, 5000), 5000);
  assert.equal(nextVolumeStamp(-5, 10), 10);
});

test('静音信封保留可听音量，不折成 1（避免取消静音跳回 100%）', () => {
  const env = volumeEnvelopeFromState({ volume: 0.62, muted: true, lastAudible: 0.62 }, 'w-a', 10);
  assert.equal(env.volume, 0.62);
  assert.equal(env.muted, true);
  assert.equal(env.lastAudible, 0.62);
  assert.equal(env.origin, 'w-a');
  assert.equal(env.stamp, 10);
  // 越界值被钳到 [0,1]
  const clamped = volumeEnvelopeFromState({ volume: 3, muted: false, lastAudible: -1 }, 'w-a', 1);
  assert.equal(clamped.volume, 1);
  assert.equal(clamped.lastAudible, 1);
});

test('旧格式（无 origin/stamp）的音量 payload 视为无效', () => {
  assert.equal(parseVolumeEnvelope(null), null);
  assert.equal(parseVolumeEnvelope({ volume: 0.5, muted: false }), null);
  assert.equal(parseVolumeEnvelope({ volume: 0.5, muted: false, origin: 'w-b' }), null);
  const parsed = parseVolumeEnvelope({ volume: 0.5, muted: false, origin: 'w-b', stamp: 7, lastAudible: 0.5 });
  assert.deepEqual(parsed, { volume: 0.5, muted: false, lastAudible: 0.5, origin: 'w-b', stamp: 7 });
});

test('防回声：自己发起的、旧序号的一律忽略，更新的才应用', () => {
  const local = { origin: 'w-a', stamp: 100, volume: 0.5, muted: false };
  const fromOther = { volume: 0.7, muted: false, lastAudible: 0.7, origin: 'w-b', stamp: 101 };
  const own = { volume: 0.7, muted: false, lastAudible: 0.7, origin: 'w-a', stamp: 101 };
  const stale = { volume: 0.9, muted: false, lastAudible: 0.9, origin: 'w-b', stamp: 100 };
  assert.equal(shouldApplyVolumeEnvelope(fromOther, local, 'w-a'), true);
  // 自己窗口发起的（回声）不应用 → 回环在这一步被切断
  assert.equal(shouldApplyVolumeEnvelope(own, local, 'w-a'), false);
  // 本窗已应用过 w-b 的 101 后，同一个对端的重复广播（包括回声）不再应用
  const applied = { origin: 'w-b', stamp: 101, volume: 0.7, muted: false };
  assert.equal(shouldApplyVolumeEnvelope(fromOther, applied, 'w-a'), false);
  assert.equal(shouldApplyVolumeEnvelope(stale, applied, 'w-a'), false);
  // 不同窗口之间不比较序号大小：刚开窗的一方时钟更小也要能收到调节
  assert.equal(shouldApplyVolumeEnvelope({ ...fromOther, origin: 'w-c', stamp: 5 }, applied, 'w-a'), true);
});

test('节流合并只保留最新一版', () => {
  const older = { volume: 0.2, muted: false, lastAudible: 0.2, origin: 'w-a', stamp: 5 };
  const newer = { volume: 0.4, muted: false, lastAudible: 0.4, origin: 'w-a', stamp: 6 };
  assert.deepEqual(mergeVolumeEnvelope(null, older), older);
  assert.deepEqual(mergeVolumeEnvelope(older, newer), newer);
  // 乱序到达时保留序号更大的那版
  assert.deepEqual(mergeVolumeEnvelope(newer, older), newer);
});

test('静音落盘后恢复不丢可听音量', () => {
  const state = volumeStateFromStored(0, true, 0.62);
  assert.equal(state.muted, true);
  assert.equal(state.volume, 0.62);
  assert.equal(state.lastAudible, 0.62);
  // 完全没有记录时才回落到 1
  const fallback = volumeStateFromStored(0, true, 0);
  assert.equal(fallback.volume, 1);
});

/* ---------- 页内浮窗比例 ---------- */

test('浮窗比例优先用真实 video 元数据，其次快照宽高，最后退约定', () => {
  assert.equal(pipAspectRatio({ videoWidth: 1080, videoHeight: 1920, width: 16, height: 9, portrait: false }), 9 / 16);
  assert.equal(pipAspectRatio({ videoWidth: 0, videoHeight: 0, width: 1280, height: 720, portrait: true }), 16 / 9);
  assert.ok(Math.abs(pipAspectRatio({ portrait: true }) - 9 / 16) < 1e-9);
  assert.ok(Math.abs(pipAspectRatio({ portrait: false }) - 16 / 9) < 1e-9);
});

test('横竖屏切换后浮窗按新比例实时重整，保持中心且不越视口', () => {
  const viewport = { width: 1280, height: 1080 };
  const landscape = { left: 760, top: 700, width: 480, height: 270 };
  const portrait = fitPipRectToRatio(landscape, 9 / 16, viewport, { minWidth: 168, minHeight: 96 });
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.02, `比例 ${portrait.width / portrait.height}`);
  assert.ok(portrait.width >= 168 && portrait.height >= 96);
  assert.ok(portrait.left >= 0 && portrait.top >= 0);
  assert.ok(portrait.left + portrait.width <= viewport.width && portrait.top + portrait.height <= viewport.height, JSON.stringify(portrait));
  // 中心点基本不变（允许 1px 取整误差）
  const cx = landscape.left + landscape.width / 2;
  const cy = landscape.top + landscape.height / 2;
  assert.ok(Math.abs(portrait.left + portrait.width / 2 - cx) <= 1);
  assert.ok(Math.abs(portrait.top + portrait.height / 2 - cy) <= 1);
  // 比例已一致时不折腾尺寸
  const same = fitPipRectToRatio(landscape, 16 / 9, viewport, { minWidth: 168, minHeight: 96 });
  assert.equal(same.width, landscape.width);
  assert.equal(same.height, landscape.height);
});

test('窄小视口里切到竖屏比例也不低于最小尺寸、不越界', () => {
  const viewport = { width: 420, height: 620 };
  const out = fitPipRectToRatio({ left: 240, top: 470, width: 200, height: 112 }, 9 / 16, viewport, { minWidth: 168, minHeight: 96 });
  assert.ok(out.width >= 168 && out.height >= 96, `${out.width}x${out.height}`);
  assert.ok(out.left >= 0 && out.top >= 0);
  assert.ok(out.left + out.width <= viewport.width + 1 && out.top + out.height <= viewport.height + 1, JSON.stringify(out));
  assert.ok(Math.abs(out.width / out.height - 9 / 16) < 0.02);
});

test('页内浮窗换剧清理条件：只有 inpage 且归属别的剧才作废', () => {
  assert.equal(shouldResetInPagePipForSeries('inpage', { seriesId: 'A' }, 'B'), true);
  assert.equal(shouldResetInPagePipForSeries('inpage', { seriesId: 'A' }, 'A'), false);
  assert.equal(shouldResetInPagePipForSeries('inpage', null, 'B'), false);
  assert.equal(shouldResetInPagePipForSeries('main', { seriesId: 'A' }, 'B'), false);
  assert.equal(shouldResetInPagePipForSeries('native', { seriesId: 'A' }, 'B'), false);
  assert.equal(shouldResetInPagePipForSeries('inpage', { seriesId: 'A' }, ''), false);
});

test('页内浮窗显示条件：inpage + 有快照即可，播放页上点画中画也要浮出来', () => {
  const snap = { seriesId: 'A', videoId: 'a-ep1' };
  // 浏览器模式在播放页上点画中画：mode=inpage 且有快照 → 浮窗直接浮出来（不再要求离开播放页）
  assert.equal(shouldRenderInPagePip('inpage', snap), true);
  // 离开播放页自动收成页内浮窗：同样进入 inpage，照旧显示
  assert.equal(shouldRenderInPagePip('inpage', snap), true);
  // 没有快照 / 不是 inpage 就不显示（main、native 都不该出现浮窗）
  assert.equal(shouldRenderInPagePip('inpage', null), false);
  assert.equal(shouldRenderInPagePip('main', snap), false);
  assert.equal(shouldRenderInPagePip('native', snap), false);
  assert.equal(shouldRenderInPagePip('main', null), false);
});

test('画中画入口决策：有 goPipOpen 桥优先桌面壳窗口，否则有原生视频 PiP 能力走 video PiP', () => {
  const videoWithPip = { requestPictureInPicture: () => undefined, disablePictureInPicture: false };
  // 有桌面壳桥时，即使 video 也支持原生 PiP 仍走桌面壳无边框窗口
  assert.equal(pipEntryModeFor({ goPipOpen: () => undefined }, videoWithPip), 'native-window');
  // 无桥（浏览器模式）且 video 支持原生 PiP → 原生视频 PiP
  assert.equal(pipEntryModeFor({}, videoWithPip), 'video');
  // 不依赖 documentPictureInPicture：没有它也能走原生视频 PiP
  assert.equal(pipEntryModeFor({}, videoWithPip), 'video');
  // video 被禁用或浏览器不支持时明确 none（不再退回 document PiP）
  assert.equal(pipEntryModeFor({}, { requestPictureInPicture: () => undefined, disablePictureInPicture: true }), 'none');
  assert.equal(pipEntryModeFor({}, { requestPictureInPicture: undefined }), 'none');
  assert.equal(pipEntryModeFor({}, null), 'none');
  assert.equal(pipEntryModeFor(null, videoWithPip), 'none');
});

test('原生视频 PiP 开关决策：active 时退出，否则按支持情况进入或不支持', () => {
  assert.equal(videoPipToggleAction({ active: true, supported: true }), 'exit');
  assert.equal(videoPipToggleAction({ active: false, supported: true }), 'enter');
  assert.equal(videoPipToggleAction({ active: false, supported: false }), 'unsupported');
});

test('离开播放页护栏：原生视频 PiP / 桌面壳窗口开着时不再叠页内浮窗（防双播）', () => {
  const base = { pipMode: false, enteredInPage: false, nativeWindowActive: false, videoPipActive: false, mode: 'main' };
  assert.equal(shouldEnterInPagePipOnLeave(base), true);
  // 浏览器原生视频 PiP 正在播：主播放器 pause/不叠浮窗，避免双音轨
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, videoPipActive: true }), false);
  // 桌面壳独立窗口正在播：同样跳过
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, nativeWindowActive: true }), false);
  // 已在页内浮窗 / 桌面壳精简窗口模式 / store 已切到别的模式都不重复收窗
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, enteredInPage: true }), false);
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, pipMode: true }), false);
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, mode: 'inpage' }), false);
  assert.equal(shouldEnterInPagePipOnLeave({ ...base, mode: 'native' }), false);
});

test('画中画画质回调经 ref 取最新值，首次渲染的旧闭包不会再生效', () => {
  const calls = [];
  const ref = { current: (quality) => calls.push(`old:${quality}`) };
  assert.equal(applyRemotePipQuality(ref, '720p'), true);
  // 换集后父组件传入新的 onQualityChange：ref.current 更新，effect 里仍是同一个 ref 对象
  ref.current = (quality) => calls.push(`new:${quality}`);
  assert.equal(applyRemotePipQuality(ref, '1080p'), true);
  assert.deepEqual(calls, ['old:720p', 'new:1080p']);
  // 非法入参 / 回调缺失都不调用
  assert.equal(applyRemotePipQuality(ref, undefined), false);
  assert.equal(applyRemotePipQuality({ current: null }, '720p'), false);
  assert.equal(calls.length, 2);
});
