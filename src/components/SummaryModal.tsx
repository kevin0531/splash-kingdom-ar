import React from 'react';
import { Coins, Home, RotateCw, Trophy } from 'lucide-react';
import { MatchSummaryData } from './ArArena';

interface SummaryModalProps {
  summary: MatchSummaryData;
  onPlayAgain: () => void;
  onBackHome: () => void;
}

export const SummaryModal: React.FC<SummaryModalProps> = ({
  summary,
  onPlayAgain,
  onBackHome,
}) => {
  const accuracy =
    summary.shotsFired > 0 ? Math.round((summary.shotsHit / summary.shotsFired) * 100) : 0;

  const sortedPlayers = summary.room
    ? [...summary.room.players].sort((a, b) => b.score - a.score)
    : [];

  let headline = '🎉 水花派對大成功！';
  if (summary.mode === 'solo') {
    headline = summary.soloVictory
      ? '👑 飛行船 Boss 濕透投降，完美通關！'
      : `🚁 完成第 ${summary.waveReached} 波無人機挑戰！`;
  } else if (summary.room?.mode === 'team3v3') {
    const { red, blue } = summary.room.teamScores;
    headline =
      red > blue
        ? '🍄 紅菇隊獲得水花勝利！'
        : blue > red
          ? '⭐ 藍星隊獲得水花勝利！'
          : '🤝 紅菇隊與藍星隊平手！';
  } else if (sortedPlayers[0]) {
    headline = `👑 ${sortedPlayers[0].avatar} ${sortedPlayers[0].name} 奪下水花冠軍！`;
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="對戰結算">
      <div className="arcade-card summary-modal">
        <div className="summary-trophy">
          <Trophy size={42} />
        </div>
        <h2>{headline}</h2>
        <div className="coins-earned-pill">
          <Coins size={18} /> 獲得 +{summary.coinsEarned} 金幣
        </div>

        <div className="summary-stats-grid">
          <div className="stat-box">
            <span>總得分</span>
            <strong>{summary.score}</strong>
          </div>
          <div className="stat-box">
            <span>{summary.mode === 'solo' ? '噴落無人機' : '噴濕對手'}</span>
            <strong>{summary.soaks}</strong>
          </div>
          <div className="stat-box">
            <span>命中率</span>
            <strong>{accuracy}%</strong>
          </div>
        </div>

        {sortedPlayers.length > 0 && (
          <div className="podium-list">
            {sortedPlayers.map((p, idx) => (
              <div
                key={p.id}
                className={`podium-row ${p.id === summary.myPlayerId ? 'is-me' : ''}`}
              >
                <span className="podium-rank">#{idx + 1}</span>
                <span className="podium-avatar">{p.avatar}</span>
                <div className="podium-name">
                  <strong>{p.name}</strong>
                  <span>噴濕 {p.soaks} 次</span>
                </div>
                <strong className="podium-score">{p.score} 分</strong>
              </div>
            ))}
          </div>
        )}

        <div className="summary-actions">
          <button type="button" className="arcade-btn btn-cream" onClick={onBackHome}>
            <Home size={18} /> 回主畫面
          </button>
          <button type="button" className="arcade-btn btn-green" onClick={onPlayAgain}>
            <RotateCw size={18} /> 再玩一場！
          </button>
        </div>
      </div>
    </div>
  );
};
