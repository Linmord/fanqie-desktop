import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import * as api from '@/services/api';
import { useAccount } from '@/stores/account';
import { humanizeError } from '@/utils/toast';
import InlineLoading from '@/components/InlineLoading';
import type {
  DeviceInfo,
  DeviceProfile,
  DeviceProfileInput,
  DeviceRegistration,
} from '@/types';

type DeviceMode = 'auto' | 'fixed';

const EMPTY_FORM: DeviceProfileInput = {
  brand: '',
  model: '',
  osVersion: '14',
  osApi: 34,
  buildId: '',
  resolution: '1080*2400',
  dpi: '480',
  language: 'zh-CN',
  cpuAbi: 'arm64-v8a',
};

function formOfProfile(profile: DeviceProfile): DeviceProfileInput {
  return {
    brand: profile.brand,
    model: profile.model,
    osVersion: profile.osVersion,
    osApi: profile.osApi,
    buildId: profile.buildId,
    resolution: profile.resolution,
    dpi: profile.dpi,
    language: profile.language,
    cpuAbi: profile.cpuAbi,
  };
}

function formOfDevice(device: DeviceInfo): DeviceProfileInput {
  return {
    brand: device.device_brand || '',
    model: device.device_type || '',
    osVersion: device.os_version || '',
    osApi: Number(device.os_api) || 0,
    buildId: device.build_id || '',
    resolution: device.resolution || '',
    dpi: device.dpi || '',
    language: device.language || 'zh-CN',
    cpuAbi: device.cpu_abi || 'arm64-v8a',
  };
}

function matchingProfileId(snapshot: DeviceRegistration | null, form: DeviceProfileInput): string {
  return snapshot?.profiles.find((profile) => (
    profile.brand === form.brand
    && profile.model === form.model
    && profile.osVersion === form.osVersion
    && profile.osApi === form.osApi
    && profile.buildId === form.buildId
  ))?.id || '';
}

function formatUnixSeconds(value?: number): string {
  if (!value) return '—';
  return new Date(value * 1000).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function validForm(form: DeviceProfileInput): boolean {
  return Boolean(form.brand.trim() && form.model.trim() && form.osVersion.trim()
    && form.buildId.trim() && form.resolution.trim() && form.dpi.trim()
    && form.language.trim() && form.cpuAbi.trim() && form.osApi > 0);
}

export default function DeviceRegistrationSettings() {
  const { message } = AntApp.useApp();
  const currentAccountId = useAccount((state) => state.currentAccountId);
  const accountName = useAccount((state) => state.user?.name || '');
  const [snapshot, setSnapshot] = useState<DeviceRegistration | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [mode, setMode] = useState<DeviceMode>('auto');
  const [form, setForm] = useState<DeviceProfileInput>(EMPTY_FORM);
  const [deviceId, setDeviceId] = useState('');
  const [installId, setInstallId] = useState('');
  const loadSeq = useRef(0);

  const applySnapshot = useCallback((next: DeviceRegistration) => {
    setSnapshot(next);
    setMode(next.device.manual_identity ? 'fixed' : 'auto');
    setForm(formOfDevice(next.device));
    setDeviceId(next.device.device_id || '');
    setInstallId(next.device.install_id || '');
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    if (!api.canDeviceRegistration) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await api.deviceRegistration();
      if (seq === loadSeq.current) applySnapshot(next);
    } catch (error) {
      if (seq === loadSeq.current) message.error(humanizeError(error, '读取设备指纹失败'));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    setSnapshot(null);
    void load();
  }, [currentAccountId, load]);

  const setField = <K extends keyof DeviceProfileInput>(key: K, value: DeviceProfileInput[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const saveAutoProfile = async () => {
    if (!validForm(form)) {
      message.warning('请把设备指纹参数填写完整');
      return;
    }
    setBusy('profile');
    try {
      const device = await api.updateDeviceProfile(form);
      setSnapshot((current) => (current ? { ...current, device } : current));
      setForm(formOfDevice(device));
      message.success('已保存到当前账号；切换账号时不会复用这组指纹');
    } catch (error) {
      message.error(humanizeError(error, '保存自动注册画像失败'));
    } finally {
      setBusy('');
    }
  };

  const saveFixedFingerprint = async () => {
    const nextId = deviceId.trim();
    const nextIid = installId.trim();
    if (!/^\d+$/.test(nextId) || !/^\d+$/.test(nextIid)) {
      message.warning('device_id 和 iid 都必须填写正整数');
      return;
    }
    if (!validForm(form)) {
      message.warning('请把设备指纹参数填写完整');
      return;
    }
    setBusy('fixed');
    try {
      const profiled = await api.updateDeviceProfile(form);
      const device = await api.setDeviceIdentity(nextId, nextIid);
      setSnapshot((current) => (current ? { ...current, device } : current));
      setForm(formOfDevice(device));
      setDeviceId(device.device_id);
      setInstallId(device.install_id);
      message.success('固定指纹已保存；取流空响应时仍会自动换成新身份', 4);
      void profiled;
    } catch (error) {
      message.error(humanizeError(error, '保存固定指纹失败'));
    } finally {
      setBusy('');
    }
  };

  const renew = async () => {
    if (!window.confirm('重新注册会替换当前 device_id / iid，旧设备不再保留。继续吗？')) return;
    setBusy('renew');
    try {
      const next = await api.renewDevice();
      applySnapshot(next);
      message.success('已生成新的设备指纹');
    } catch (error) {
      message.error(humanizeError(error, '重新注册设备失败'));
    } finally {
      setBusy('');
    }
  };

  const profileId = matchingProfileId(snapshot, form);
  const device = snapshot?.device;
  const fixed = mode === 'fixed';

  return (
    <section className="settings-section device-fingerprint-settings">
      <div className="settings-section-row-head">
        <h2 className="settings-section-title">设备指纹</h2>
        <div className="device-mode-switch" role="group" aria-label="设备指纹模式">
          <button
            type="button"
            className={fixed ? '' : 'active'}
            onClick={() => setMode('auto')}
          >
            自动注册
          </button>
          <button
            type="button"
            className={fixed ? 'active' : ''}
            onClick={() => setMode('fixed')}
          >
            固定身份
          </button>
        </div>
      </div>
      <div className="fingerprint-notice">
        <strong>指纹会影响内容分发{accountName ? ` · 当前账号 ${accountName}` : ''}</strong>
        <span>每个账号独立保存设备指纹；切换账号时会按该账号的指纹重新注册，且不同账号不能共用同一组指纹。品牌、型号、系统版本、分辨率、语言和设备 ID 共同组成用户画像，可能影响榜单、推荐流和部分接口的可见内容。固定身份只保存当前这组参数；取流返回空响应时仍会自动换成新身份。</span>
      </div>
      {!api.canDeviceRegistration ? (
        <p className="settings-empty">当前服务端不支持设备指纹管理，请更新客户端。</p>
      ) : loading && !snapshot ? (
        <InlineLoading text="正在读取设备指纹…" />
      ) : snapshot && device && (
        <>
          <div className="fingerprint-hero">
            <div className="fingerprint-hero-head">
              <div>
                <span className="fingerprint-kicker">当前指纹</span>
                <strong>{device.device_brand || '未知'} {device.device_type || '未知设备'}</strong>
              </div>
              <span className={`fingerprint-badge ${fixed ? 'is-fixed' : ''}`}>
                {fixed ? '固定身份' : '自动注册'}
              </span>
            </div>
            <div className="fingerprint-tags">
              <span>Android {device.os_version || '—'}</span>
              <span>API {device.os_api || '—'}</span>
              <span>{device.resolution || '—'}</span>
              <span>{device.dpi || '—'} DPI</span>
              <span>{device.language || '—'}</span>
              <span>{device.cpu_abi || '—'}</span>
            </div>
            <div className="device-id-grid fingerprint-id-grid">
              <label>
                <span>device_id</span>
                <code>{device.device_id || '—'}</code>
              </label>
              <label>
                <span>iid（install_id）</span>
                <code>{device.install_id || '—'}</code>
              </label>
            </div>
            <div className="fingerprint-stats">
              <span>番茄小说 App {snapshot.appVersion || '—'}{snapshot.appVersionCode ? `（${snapshot.appVersionCode}）` : ''}</span>
              <span>注册于 {formatUnixSeconds(device.registered_at)}</span>
              <span>累计取流 {Number(device.v5_total) || 0} 次</span>
              {device.v5_last_empty_at ? <span>最近空包 {formatUnixSeconds(device.v5_last_empty_at)}</span> : null}
              {device.replace_reason ? (
                <span>上次更换 {formatUnixSeconds(device.replaced_at)} · {device.replace_reason}</span>
              ) : null}
            </div>
          </div>

          <div className="device-editor-card">
            <div className="device-edit-head">
              <div>
                <strong>{fixed ? '固定参数编辑' : '自动注册画像'}</strong>
                <span>
                  {fixed
                    ? '指定 device_id、iid 和完整指纹参数；保存后当前设备会绑定这组身份'
                    : '设置自动注册时使用的品牌、型号和系统参数；每次注册会生成新的 device_id / iid'}
                </span>
              </div>
            </div>
            <div className="device-profile-form">
              {fixed && (
                <>
                  <label className="device-field">
                    <span>device_id</span>
                    <input
                      value={deviceId}
                      onChange={(event) => setDeviceId(event.target.value)}
                      inputMode="numeric"
                      placeholder="正整数"
                    />
                  </label>
                  <label className="device-field">
                    <span>iid（install_id）</span>
                    <input
                      value={installId}
                      onChange={(event) => setInstallId(event.target.value)}
                      inputMode="numeric"
                      placeholder="正整数"
                    />
                  </label>
                </>
              )}
              <label className="device-field device-field-wide">
                <span>预置画像</span>
                <select
                  value={profileId}
                  onChange={(event) => {
                    const profile = snapshot.profiles.find((item) => item.id === event.target.value);
                    if (profile) setForm(formOfProfile(profile));
                  }}
                >
                  <option value="">自定义画像</option>
                  {snapshot.profiles.map((profile) => (
                    <option value={profile.id} key={profile.id}>{profile.name}</option>
                  ))}
                </select>
              </label>
              <label className="device-field">
                <span>品牌</span>
                <input value={form.brand} onChange={(event) => setField('brand', event.target.value)} />
              </label>
              <label className="device-field">
                <span>型号</span>
                <input value={form.model} onChange={(event) => setField('model', event.target.value)} />
              </label>
              <label className="device-field">
                <span>Android 版本</span>
                <input value={form.osVersion} onChange={(event) => setField('osVersion', event.target.value)} />
              </label>
              <label className="device-field">
                <span>API 级别</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={form.osApi}
                  onChange={(event) => setField('osApi', Number(event.target.value) || 0)}
                />
              </label>
              <label className="device-field">
                <span>构建号</span>
                <input value={form.buildId} onChange={(event) => setField('buildId', event.target.value)} />
              </label>
              <label className="device-field">
                <span>分辨率</span>
                <input value={form.resolution} onChange={(event) => setField('resolution', event.target.value)} />
              </label>
              <label className="device-field">
                <span>DPI</span>
                <input value={form.dpi} onChange={(event) => setField('dpi', event.target.value)} />
              </label>
              <label className="device-field">
                <span>语言</span>
                <input value={form.language} onChange={(event) => setField('language', event.target.value)} />
              </label>
              <label className="device-field">
                <span>CPU ABI</span>
                <input value={form.cpuAbi} onChange={(event) => setField('cpuAbi', event.target.value)} />
              </label>
            </div>
            <details className="fingerprint-help">
              <summary>这些参数分别影响什么？</summary>
              <p>品牌、型号、系统版本和构建号决定 App 设备画像；分辨率、DPI 和语言会影响页面布局与内容分发；CPU ABI 用于匹配客户端架构；device_id 与 iid 是账号与推荐系统的设备身份。</p>
            </details>
            <div className="settings-actions device-pool-actions">
              <button
                className={fixed ? 'btn-primary' : 'btn-secondary'}
                disabled={!!busy}
                onClick={() => void (fixed ? saveFixedFingerprint() : saveAutoProfile())}
              >
                {busy === 'fixed' || busy === 'profile'
                  ? '保存中…'
                  : fixed ? '保存固定指纹' : '保存自动画像'}
              </button>
              <button className="btn-secondary" disabled={!!busy} onClick={() => void renew()}>
                {busy === 'renew' ? '注册中…' : '重新生成指纹'}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
