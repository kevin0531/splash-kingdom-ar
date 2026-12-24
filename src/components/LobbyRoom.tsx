import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Bot,
  Copy,
  Check,
  Play,
  QrCode,
  Shirt,
  Users,
} from 'lucide-react';
import {
  BLASTERS,
  DURATION_OPTIONS,
  RoomSnapshot,
  TeamId,
} from '../../shared/protocol';

interface LobbyRoomProps {
  room: RoomSnapshot;
  myPlayerId: string;
  onSwitchTeam: (team: TeamId) => void;
  onSetDuration: (sec: number) => void;
  onFillBots: () => void;
  onRemoveBots: () => void;
  onStartMatch: () => void;
  onOpenScanner: () => void;
  onLeave: () => void;
}

export const LobbyRoom: React.FC<LobbyRoomProps> = ({
  room,
  myPlayerId,
  onSwitchTeam,
  onSetDuration,
  onFillBots,
  onRemoveBots,
  onStartMatch,
  onOpenScanner,
  onLeave,
}) => {
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [joinUrl, setJoinUrl] = useState<string>('');

  const isHost = room.hostId === myPlayerId;
  const maxPlayers = room.mode === 'team3v3' ? 6 : 4;
  const hasBots = room.players.some((p) => p.isBot);
  const me = room.players.find((p) => p.id === myPlayerId);

  useEffect(() => {
    let active = true;
    async function buildJoinLink() {
      let host = window.location.host;
      const proto = window.location.protocol;
      const basePath = window.location.pathname.endsWith('/')
        ? window.location.pathname
        : `${window.location.pathname}/`;
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        try {
          const res = await fetch('/api/network');
          if (res.ok) {
            const info = (await res.json()) as { ips?: string[] };
            if (info.ips && info.ips.length > 0) {
              const port = window.location.port ? `:${window.location.port}` : '';
              host = `${info.ips[0]}${port}`;
            }
          }
        } catch {
          // fallback to current host
        }
      }
      const url = `${proto}//${host}${basePath}?room=${room.code}`;
      if (!active) return;
      setJoinUrl(url);
      try {
        const dataUrl = await QRCode.toDataURL(url, {
          width: 220,
          margin: 2,
          color: { dark: '#1B254B', light: '#FFFBF0' },
        });
        if (active) setQrDataUrl(dataUrl);
      } catch {
        // ignore
      }
    }
    void buildJoinLink();
    return () => {
      active = false;
    };
  }, [room.code]);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const redTeam = room.players.filter((p) => p.team === 'red');
  const blueTeam = room.players.filter((p) => p.team === 'blue');

  return (
    <div className="lobby-shell">
      <div className="lobby-topbar">
        <button type="button" className="arcade-btn btn-cream btn-sm" onClick={onLeave}>
          <ArrowLeft size={16} /> 離開房間
        </button>
        <div className="badge-pill badge-blue">
          <Users size={15} /> {room.mode === 'team3v3' ? '6 人 3v3 團隊賽' : '4 人水槍大混戰'}（
          {room.players.length}/{maxPlayers}）
        </div>
      </div>

      <div className="arcade-card room-code-card">
        <div className="room-code-left">
          <span className="room-code-label">跨平台房間代碼（iOS／Android 通用）</span>
          <div className="room-code-display">{room.code}</div>
        </div>
        <div className="room-code-actions">
          <button type="button" className="arcade-btn btn-gold btn-sm" onClick={handleCopyCode}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? '已複製' : '複製代碼'}
          </button>
          <button
            type="button"
            className="arcade-btn btn-blue btn-sm"
            onClick={() => setShowQr((s) => !s)}
          >
            <QrCode size={16} /> {showQr ? '隱藏 QR' : '掃碼加入'}
          </button>
        </div>
      </div>

      {showQr && (
        <div className="arcade-card qr-panel">
          {qrDataUrl && <img src={qrDataUrl} alt="掃碼加入房間" className="qr-image" />}
          <div className="qr-info">
            <h3>📱 手機掃碼免安裝即玩</h3>
            <p>請讓同房間的 iOS／Android 朋友連上同一個 Wi-Fi 並掃描上方條碼，即可直接進入本房間！</p>
            <code className="join-url-pill">{joinUrl}</code>
            <p className="qr-tip">
              💡 若為 HTTPS 線上版（如 GitHub Pages），手機掃碼即可直接啟用相機、陀螺儀與跨平台 P2P 連線！
            </p>
          </div>
        </div>
      )}

      {/* Match Duration Selector */}
      <div className="arcade-card duration-bar">
        <div className="duration-bar-label">
          <strong>⏱️ 本局遊戲時間：{room.durationSec} 秒</strong>
          <span>{isHost ? '房主可自選節奏，預設 60 秒極速對決' : '由房主設定本局時長'}</span>
        </div>
        <div className="duration-pills" role="group" aria-label="對戰時長">
          {DURATION_OPTIONS.map((sec) => (
            <button
              key={sec}
              type="button"
              disabled={!isHost}
              className={`duration-pill ${room.durationSec === sec ? 'active' : ''}`}
              onClick={() => onSetDuration(sec)}
            >
              {sec} 秒
            </button>
          ))}
        </div>
      </div>

      {/* Outfit scan reminder bar */}
      <div className="arcade-card outfit-bar">
        <div className="outfit-bar-left">
          <span className="swatch-dot-lg" style={{ background: me?.outfit.hex || '#E52521' }} />
          <div>
            <strong>我的識別上衣色：{me?.outfit.label}</strong>
            <p>每位玩家穿上不同色系上衣，AI 鏡頭準確度最高！</p>
          </div>
        </div>
        <button type="button" className="arcade-btn btn-cream btn-sm" onClick={onOpenScanner}>
          <Shirt size={16} /> 重新掃描衣服
        </button>
      </div>

      {/* Player Roster */}
      {room.mode === 'team3v3' ? (
        <div className="teams-grid">
          <div className="arcade-card team-col team-red">
            <div className="team-header">
              <h3>🍄 紅菇隊（{redTeam.length}/3）</h3>
              {me?.team !== 'red' && redTeam.length < 3 && (
                <button
                  type="button"
                  className="arcade-btn btn-red btn-xs"
                  onClick={() => onSwitchTeam('red')}
                >
                  換到紅隊
                </button>
              )}
            </div>
            <div className="roster-list">
              {redTeam.map((p) => (
                <div key={p.id} className={`player-row ${p.id === myPlayerId ? 'is-me' : ''}`}>
                  <span className="player-avatar">{p.avatar}</span>
                  <div className="player-meta">
                    <strong>
                      {p.name} {p.isHost ? '👑' : ''} {p.isBot ? '(練習對手)' : ''}
                    </strong>
                    <span>{BLASTERS[p.blaster].name}</span>
                  </div>
                  <span
                    className="swatch-dot"
                    style={{ background: p.outfit.hex }}
                    title={`上衣色：${p.outfit.label}`}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="arcade-card team-col team-blue">
            <div className="team-header">
              <h3>⭐ 藍星隊（{blueTeam.length}/3）</h3>
              {me?.team !== 'blue' && blueTeam.length < 3 && (
                <button
                  type="button"
                  className="arcade-btn btn-blue btn-xs"
                  onClick={() => onSwitchTeam('blue')}
                >
                  換到藍隊
                </button>
              )}
            </div>
            <div className="roster-list">
              {blueTeam.map((p) => (
                <div key={p.id} className={`player-row ${p.id === myPlayerId ? 'is-me' : ''}`}>
                  <span className="player-avatar">{p.avatar}</span>
                  <div className="player-meta">
                    <strong>
                      {p.name} {p.isHost ? '👑' : ''} {p.isBot ? '(練習對手)' : ''}
                    </strong>
                    <span>{BLASTERS[p.blaster].name}</span>
                  </div>
                  <span
                    className="swatch-dot"
                    style={{ background: p.outfit.hex }}
                    title={`上衣色：${p.outfit.label}`}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="arcade-card">
          <h3 className="section-title">💦 參賽水槍手（{room.players.length}/4）</h3>
          <div className="roster-grid-4">
            {room.players.map((p) => (
              <div key={p.id} className={`player-card-tile ${p.id === myPlayerId ? 'is-me' : ''}`}>
                <div className="tile-avatar">{p.avatar}</div>
                <strong>
                  {p.name} {p.isHost ? '👑' : ''}
                </strong>
                <span className="tile-sub">
                  {p.isBot ? '🤖 虛擬練習對手' : '📱 真人玩家'} ・ {BLASTERS[p.blaster].name}
                </span>
                <div className="tile-outfit">
                  <span className="swatch-dot" style={{ background: p.outfit.hex }} />
                  <span>{p.outfit.label}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Host Actions */}
      <div className="lobby-footer-actions">
        {isHost ? (
          <>
            <div className="bot-controls">
              {room.players.length < maxPlayers && (
                <button type="button" className="arcade-btn btn-cream" onClick={onFillBots}>
                  <Bot size={18} /> 補滿虛擬練習對手
                </button>
              )}
              {hasBots && (
                <button type="button" className="arcade-btn btn-cream" onClick={onRemoveBots}>
                  清除練習對手
                </button>
              )}
            </div>
            <button
              type="button"
              className="arcade-btn btn-green btn-lg"
              onClick={onStartMatch}
              disabled={room.players.length < 2}
            >
              <Play size={22} /> 開始水槍大作戰！
            </button>
          </>
        ) : (
          <div className="waiting-host-pill">⏳ 等待房主按下「開始水槍大作戰」...</div>
        )}
      </div>
    </div>
  );
};
