import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Coins,
  Shirt,
  Sparkles,
  Swords,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import {
  AVATAR_CHOICES,
  BLASTERS,
  BlasterId,
  DEFAULT_MATCH_DURATION_SEC,
  DURATION_OPTIONS,
  GameMode,
  MatchDurationSec,
  OutfitColor,
  PowerUpType,
  RoomSnapshot,
  ServerMessage,
  TeamId,
} from '../shared/protocol';
import { ArArena, MatchSummaryData } from './components/ArArena';
import { ArmoryModal } from './components/ArmoryModal';
import { LobbyRoom } from './components/LobbyRoom';
import { OutfitScannerModal } from './components/OutfitScannerModal';
import { SummaryModal } from './components/SummaryModal';
import { arcadeAudio } from './game/audio';
import { ConnectionStatus, MultiplayerClient } from './game/multiplayer';
import { requestMotionPermissions } from './game/sensors';
import { PlayerProfile, loadProfile, saveProfile } from './game/storage';

type ScreenState = 'home' | 'lobby' | 'arena';

export function App() {
  const [profile, setProfile] = useState<PlayerProfile>(() => loadProfile());
  const [screen, setScreen] = useState<ScreenState>('home');
  const [activeMode, setActiveMode] = useState<GameMode>('solo');
  const [matchDurationSec, setMatchDurationSec] = useState<MatchDurationSec>(
    DEFAULT_MATCH_DURATION_SEC,
  );
  const [joinCodeInput, setJoinCodeInput] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });

  const [connStatus, setConnStatus] = useState<ConnectionStatus>('disconnected');
  const [myPlayerId, setMyPlayerId] = useState('');
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);

  const [showScanner, setShowScanner] = useState(false);
  const [showArmory, setShowArmory] = useState(false);
  const [summary, setSummary] = useState<MatchSummaryData | null>(null);

  const [lastIncomingHit, setLastIncomingHit] = useState<{
    id: number;
    fromName: string;
    soaked: boolean;
    blockedByShield?: boolean;
    blockedByStar?: boolean;
  } | null>(null);

  const [lastSoapAttack, setLastSoapAttack] = useState<{
    id: number;
    fromName: string;
    durationMs: number;
  } | null>(null);

  const mpRef = useRef<MultiplayerClient | null>(null);

  useEffect(() => {
    arcadeAudio.setMuted(profile.soundMuted);
    saveProfile(profile);
  }, [profile]);

  const showError = useCallback((msg: string) => {
    setErrorToast(msg);
  }, []);

  useEffect(() => {
    if (!errorToast) return;
    const t = window.setTimeout(() => setErrorToast(null), 3800);
    return () => window.clearTimeout(t);
  }, [errorToast]);

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      if (msg.type === 'welcome') {
        setMyPlayerId(msg.playerId);
        setRoom(msg.room);
        setActiveMode(msg.room.mode);
        if (msg.room.status === 'playing') {
          setSummary(null);
          setScreen('arena');
        } else {
          setScreen('lobby');
        }
      } else if (msg.type === 'room_state') {
        setRoom(msg.room);
        setActiveMode(msg.room.mode);
        if (msg.room.status === 'playing') {
          setSummary(null);
          setScreen('arena');
        }
      } else if (msg.type === 'hit_received') {
        setLastIncomingHit({
          id: Date.now() + Math.random(),
          fromName: msg.fromName,
          soaked: msg.soaked,
          blockedByShield: msg.blockedByShield,
          blockedByStar: msg.blockedByStar,
        });
      } else if (msg.type === 'soap_attack') {
        setLastSoapAttack({
          id: Date.now() + Math.random(),
          fromName: msg.fromName,
          durationMs: msg.durationMs,
        });
      } else if (msg.type === 'error') {
        showError(msg.message);
      }
    },
    [showError],
  );

  const ensureClient = useCallback(() => {
    if (!mpRef.current) {
      mpRef.current = new MultiplayerClient(handleServerMessage, setConnStatus);
    }
    mpRef.current.connect();
    return mpRef.current;
  }, [handleServerMessage]);

  useEffect(() => {
    return () => {
      mpRef.current?.disconnect();
    };
  }, []);

  const handleStartSolo = () => {
    arcadeAudio.unlock();
    arcadeAudio.playCoin();
    // Trigger iOS gyro permission directly inside user click gesture!
    void requestMotionPermissions();
    setActiveMode('solo');
    setRoom(null);
    setSummary(null);
    setScreen('arena');
  };

  const handleCreateRoom = (mode: 'ffa' | 'team3v3') => {
    arcadeAudio.unlock();
    arcadeAudio.playCoin();
    setSummary(null);
    const client = ensureClient();
    client.send({
      type: 'create_room',
      mode,
      player: {
        name: profile.name,
        avatar: profile.avatar,
        outfit: profile.outfit,
        blaster: profile.blaster,
      },
    });
  };

  const handleJoinRoom = (e?: React.FormEvent) => {
    e?.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (!code) {
      showError('請輸入 4 碼房間代碼！');
      return;
    }
    arcadeAudio.unlock();
    arcadeAudio.playCoin();
    setSummary(null);
    const client = ensureClient();
    client.send({
      type: 'join_room',
      code,
      player: {
        name: profile.name,
        avatar: profile.avatar,
        outfit: profile.outfit,
        blaster: profile.blaster,
      },
    });
  };

  const handleUpdateOutfit = (outfit: OutfitColor) => {
    setProfile((prev) => ({ ...prev, outfit }));
    if (room && mpRef.current) {
      mpRef.current.send({ type: 'update_player', outfit });
    }
  };

  const handleSelectBlaster = (blaster: BlasterId) => {
    arcadeAudio.playCoin();
    setProfile((prev) => ({ ...prev, blaster }));
    if (room && mpRef.current) {
      mpRef.current.send({ type: 'update_player', blaster });
    }
  };

  const handleUnlockBlaster = (id: BlasterId) => {
    const cost = BLASTERS[id].unlockCoins;
    setProfile((prev) => {
      if (prev.coins < cost || prev.unlockedBlasters.includes(id)) return prev;
      arcadeAudio.playBlockPowerUp();
      return {
        ...prev,
        coins: prev.coins - cost,
        blaster: id,
        unlockedBlasters: [...prev.unlockedBlasters, id],
      };
    });
  };

  const handleExitArena = useCallback((result?: MatchSummaryData) => {
    if (result) {
      setProfile((prev) => ({
        ...prev,
        coins: prev.coins + result.coinsEarned,
        bestWave: Math.max(prev.bestWave, result.waveReached),
        bestSoloScore:
          result.mode === 'solo' ? Math.max(prev.bestSoloScore, result.score) : prev.bestSoloScore,
        totalSoaks: prev.totalSoaks + result.soaks,
      }));
      setSummary(result);
      setScreen(result.mode === 'solo' || !room ? 'home' : 'lobby');
      return;
    }
    if (room) {
      mpRef.current?.send({ type: 'leave_room' });
      setRoom(null);
    }
    setScreen('home');
  }, [room]);

  const handleLeaveLobby = () => {
    mpRef.current?.send({ type: 'leave_room' });
    setRoom(null);
    setScreen('home');
  };

  if (screen === 'arena') {
    return (
      <ArArena
        mode={activeMode}
        durationSec={room?.durationSec || matchDurationSec}
        profile={profile}
        room={room}
        myPlayerId={myPlayerId}
        lastIncomingHit={lastIncomingHit}
        lastSoapAttack={lastSoapAttack}
        onReportHit={(targetId, damage, weapon) => {
          mpRef.current?.send({ type: 'report_hit', targetId, damage, weapon });
        }}
        onUseMultiplayerPowerUp={(powerUp: PowerUpType, targetId?: string) => {
          mpRef.current?.send({ type: 'use_powerup', powerUp, targetId });
        }}
        onExit={handleExitArena}
        onToggleMute={() => setProfile((p) => ({ ...p, soundMuted: !p.soundMuted }))}
        muted={profile.soundMuted}
      />
    );
  }

  return (
    <div className="app-viewport">
      {/* Cheerful floating clouds backdrop */}
      <div className="sky-decor" aria-hidden="true">
        <div className="cloud-puff c1" />
        <div className="cloud-puff c2" />
        <div className="cloud-puff c3" />
        <div className="meadow-wave" />
      </div>

      {errorToast && <div className="error-toast">{errorToast}</div>}

      <main className="main-container">
        {screen === 'lobby' && room ? (
          <LobbyRoom
            room={room}
            myPlayerId={myPlayerId}
            onSwitchTeam={(team: TeamId) => mpRef.current?.send({ type: 'update_player', team })}
            onSetDuration={(sec: number) => mpRef.current?.send({ type: 'set_duration', durationSec: sec })}
            onFillBots={() => mpRef.current?.send({ type: 'fill_bots' })}
            onRemoveBots={() => mpRef.current?.send({ type: 'remove_bots' })}
            onStartMatch={() => {
              arcadeAudio.unlock();
              void requestMotionPermissions();
              mpRef.current?.send({ type: 'start_match' });
            }}
            onOpenScanner={() => setShowScanner(true)}
            onLeave={handleLeaveLobby}
          />
        ) : (
          <div className="home-stack">
            {/* Top Utility Bar */}
            <header className="top-bar">
              <div className="brand-mark">
                <span className="brand-drop">💦</span>
                <div>
                  <h1>水花王國 AR</h1>
                  <p>SPLASH KINGDOM PARTY</p>
                </div>
              </div>
              <div className="top-actions">
                <span className="coin-pill">
                  <Coins size={16} /> {profile.coins}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setProfile((p) => ({ ...p, soundMuted: !p.soundMuted }))}
                  aria-label="切換音效"
                >
                  {profile.soundMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
              </div>
            </header>

            {/* Hero Welcome Card */}
            <section className="arcade-card hero-card">
              <div className="hero-badges">
                <span className="badge-pill badge-gold">免額外裝備</span>
                <span className="badge-pill badge-green">零血腥・全年齡派對</span>
                <span className="badge-pill badge-blue">iOS ＆ Android 跨平台</span>
              </div>
              <h2>手機就是你的彩虹水槍！</h2>
              <p className="hero-desc">
                打開相機與陀螺儀，在客廳或公園瞄準同房間真人與空中問號方塊，發射水花與泡泡道具把對手變成落湯雞！
              </p>

              {/* Player Identity + Outfit Color Strip */}
              <div className="profile-strip">
                <div className="profile-edit-group">
                  <button
                    type="button"
                    className="avatar-cycle-btn"
                    title="點擊切換頭像"
                    onClick={() => {
                      const idx = AVATAR_CHOICES.indexOf(profile.avatar);
                      const next = AVATAR_CHOICES[(idx + 1) % AVATAR_CHOICES.length];
                      setProfile((p) => ({ ...p, avatar: next }));
                    }}
                  >
                    {profile.avatar}
                  </button>
                  <input
                    type="text"
                    className="name-input"
                    value={profile.name}
                    maxLength={14}
                    aria-label="玩家暱稱"
                    placeholder="輸入暱稱"
                    onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>

                <div className="profile-quick-btns">
                  <button
                    type="button"
                    className="arcade-btn btn-cream btn-sm"
                    onClick={() => setShowScanner(true)}
                  >
                    <span className="swatch-dot" style={{ background: profile.outfit.hex }} />
                    <Shirt size={15} /> 上衣掃描
                  </button>
                  <button
                    type="button"
                    className="arcade-btn btn-gold btn-sm"
                    onClick={() => setShowArmory(true)}
                  >
                    <Wrench size={15} /> {BLASTERS[profile.blaster].name}
                  </button>
                </div>
              </div>
            </section>

            {/* 3 Game Mode Cards */}
            <section className="modes-grid" aria-label="遊戲模式選擇">
              <article className="arcade-card mode-card mode-solo">
                <div className="mode-icon">🚁</div>
                <div className="mode-body">
                  <span className="mode-tag">單人 3 波極速挑戰</span>
                  <h3>單人打無人機</h3>
                  <p>
                    限時 {matchDurationSec} 秒擊退 3 波無人機與飛行船 Boss，打破空中「?」方塊拿無敵星！
                  </p>
                  <div className="duration-pills compact" role="group" aria-label="單人對局時長">
                    {DURATION_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`duration-pill ${matchDurationSec === sec ? 'active' : ''}`}
                        onClick={() => setMatchDurationSec(sec)}
                      >
                        ⏱️ {sec} 秒
                      </button>
                    ))}
                  </div>
                  {profile.bestWave > 0 && (
                    <div className="record-line">
                      <Trophy size={14} /> 最高紀錄：第 {profile.bestWave} 波 ・ {profile.bestSoloScore} 分
                    </div>
                  )}
                </div>
                <button type="button" className="arcade-btn btn-green" onClick={handleStartSolo}>
                  <Sparkles size={18} /> 立即開玩
                </button>
              </article>

              <article className="arcade-card mode-card mode-ffa">
                <div className="mode-icon">💦</div>
                <div className="mode-body">
                  <span className="mode-tag">最多 4 人</span>
                  <h3>4 人大混戰</h3>
                  <p>
                    AI 相機鎖定同房間真人上衣色塊！人人互噴搶高分，也可補滿練習對手單機體驗。
                  </p>
                </div>
                <button
                  type="button"
                  className="arcade-btn btn-red"
                  onClick={() => handleCreateRoom('ffa')}
                >
                  <Swords size={18} /> 建立 4 人房
                </button>
              </article>

              <article className="arcade-card mode-card mode-3v3">
                <div className="mode-icon">🚩</div>
                <div className="mode-body">
                  <span className="mode-tag">最多 6 人</span>
                  <h3>6 人 3v3 團隊賽</h3>
                  <p>
                    紅菇隊 vs 藍星隊！內建隊友防誤噴護盾、大水球與肥皂泡泡團隊戰術。
                  </p>
                </div>
                <button
                  type="button"
                  className="arcade-btn btn-blue"
                  onClick={() => handleCreateRoom('team3v3')}
                >
                  <Users size={18} /> 建立 3v3 房
                </button>
              </article>
            </section>

            {/* Quick Join Room Code Bar */}
            <section className="arcade-card join-card">
              <form className="join-form" onSubmit={handleJoinRoom}>
                <div className="join-label">
                  <strong>🔗 加入朋友的房間</strong>
                  <span>
                    輸入 4 碼代碼跨平台同樂（
                    {connStatus === 'connected'
                      ? '連線就緒'
                      : connStatus === 'connecting'
                        ? '連線中...'
                        : import.meta.env.DEV
                          ? '本機待機中'
                          : 'P2P 跨平台待命'}
                    ）
                  </span>
                </div>
                <div className="join-controls">
                  <input
                    type="text"
                    className="code-input"
                    value={joinCodeInput}
                    maxLength={6}
                    placeholder="例如 STAR"
                    aria-label="4 碼房間代碼"
                    onChange={(e) =>
                      setJoinCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                    }
                  />
                  <button type="submit" className="arcade-btn btn-gold">
                    加入戰局
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}

        <footer className="subtle-credit" aria-label="作者署名">
          Vibe coded by 小凱 (2026)
        </footer>
      </main>

      {showScanner && (
        <OutfitScannerModal
          current={profile.outfit}
          onSelect={handleUpdateOutfit}
          onClose={() => setShowScanner(false)}
        />
      )}

      {showArmory && (
        <ArmoryModal
          profile={profile}
          onSelectBlaster={handleSelectBlaster}
          onUnlockBlaster={handleUnlockBlaster}
          onClose={() => setShowArmory(false)}
        />
      )}

      {summary && (
        <SummaryModal
          summary={summary}
          onPlayAgain={() => {
            const prevMode = summary.mode;
            setSummary(null);
            if (prevMode === 'solo') {
              handleStartSolo();
            } else if (room && room.hostId === myPlayerId) {
              mpRef.current?.send({ type: 'start_match' });
            } else {
              setScreen('lobby');
            }
          }}
          onBackHome={() => {
            setSummary(null);
            if (room) {
              handleLeaveLobby();
            } else {
              setScreen('home');
            }
          }}
        />
      )}
    </div>
  );
}

export default App;
