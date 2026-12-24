import React from 'react';
import { Check, Coins, Lock, Sparkles, X } from 'lucide-react';
import { BLASTERS, BlasterId, POWERUPS } from '../../shared/protocol';
import { PlayerProfile } from '../game/storage';

interface ArmoryModalProps {
  profile: PlayerProfile;
  onSelectBlaster: (id: BlasterId) => void;
  onUnlockBlaster: (id: BlasterId) => void;
  onClose: () => void;
}

export const ArmoryModal: React.FC<ArmoryModalProps> = ({
  profile,
  onSelectBlaster,
  onUnlockBlaster,
  onClose,
}) => {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const blasterList = Object.values(BLASTERS);
  const powerupList = Object.values(POWERUPS);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="水槍工坊與道具圖鑑">
      <div className="arcade-card armory-modal">
        <div className="modal-header">
          <div>
            <span className="badge-pill badge-gold">
              <Coins size={14} /> 金幣 {profile.coins}
            </span>
            <h2>🔫 水槍工坊 ＆ 道具圖鑑</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="關閉">
            <X size={20} />
          </button>
        </div>

        <h3 className="section-title">選擇你的歡樂水槍</h3>
        <div className="blaster-list">
          {blasterList.map((b) => {
            const unlocked = profile.unlockedBlasters.includes(b.id);
            const equipped = profile.blaster === b.id;
            const canBuy = profile.coins >= b.unlockCoins;
            const speedPct = Math.min(100, Math.round((180 / b.fireRateMs) * 85));
            const powerPct = Math.min(100, b.damage * 48);
            const radiusPct = Math.min(100, Math.round((b.splashRadius / 90) * 100));

            return (
              <div key={b.id} className={`blaster-card ${equipped ? 'equipped' : ''}`}>
                <div className="blaster-top">
                  <div className="blaster-swatch" style={{ background: b.color }}>
                    <span>💦</span>
                  </div>
                  <div className="blaster-info">
                    <h4>{b.name}</h4>
                    <p>{b.subtitle}</p>
                  </div>
                  {equipped ? (
                    <span className="badge-pill badge-green">
                      <Check size={14} /> 裝備中
                    </span>
                  ) : unlocked ? (
                    <button
                      type="button"
                      className="arcade-btn btn-blue btn-sm"
                      onClick={() => onSelectBlaster(b.id)}
                    >
                      換上這把
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="arcade-btn btn-gold btn-sm"
                      disabled={!canBuy}
                      onClick={() => onUnlockBlaster(b.id)}
                    >
                      <Lock size={14} /> {b.unlockCoins} 金幣解鎖
                    </button>
                  )}
                </div>

                <div className="stat-bars">
                  <div className="stat-row">
                    <span>射速</span>
                    <div className="stat-track">
                      <div className="stat-fill fill-blue" style={{ width: `${speedPct}%` }} />
                    </div>
                  </div>
                  <div className="stat-row">
                    <span>水力</span>
                    <div className="stat-track">
                      <div className="stat-fill fill-red" style={{ width: `${powerPct}%` }} />
                    </div>
                  </div>
                  <div className="stat-row">
                    <span>水花範圍</span>
                    <div className="stat-track">
                      <div className="stat-fill fill-green" style={{ width: `${radiusPct}%` }} />
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <h3 className="section-title">
          <Sparkles size={16} /> 戰場「?」問號方塊道具一覽
        </h3>
        <div className="powerup-grid">
          {powerupList.map((p) => (
            <div key={p.type} className="powerup-item">
              <div className="powerup-badge" style={{ background: p.color }}>
                {p.emoji}
              </div>
              <div>
                <strong>{p.name}</strong>
                <p>{p.shortDesc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
