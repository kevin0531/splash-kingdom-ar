import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Crosshair,
  RefreshCw,
  X,
} from 'lucide-react';
import { OutfitColor, PRESET_OUTFITS } from '../../shared/protocol';
import { sampleCenterOutfitColor } from '../game/vision';

interface OutfitScannerModalProps {
  current: OutfitColor;
  onSelect: (color: OutfitColor) => void;
  onClose: () => void;
}

export const OutfitScannerModal: React.FC<OutfitScannerModalProps> = ({
  current,
  onSelect,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraOk, setCameraOk] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [liveColor, setLiveColor] = useState<OutfitColor>(current);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let active = true;

    async function startCam() {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('此裝置或瀏覽器無法開啟相機，請直接從下方挑選上衣顏色。');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
          setCameraOk(true);
        }
      } catch {
        if (active) {
          setCameraOk(false);
          setCameraError('尚未取得相機權限（手機需使用 HTTPS 連線），可直接點選下方上衣顏色！');
        }
      }
    }

    void startCam();

    return () => {
      active = false;
      stream?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [facing]);

  useEffect(() => {
    if (!cameraOk) return;
    const timer = window.setInterval(() => {
      if (videoRef.current) {
        const sampled = sampleCenterOutfitColor(videoRef.current);
        if (sampled) setLiveColor(sampled);
      }
    }, 280);
    return () => window.clearInterval(timer);
  }, [cameraOk]);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="掃描上衣顏色">
      <div className="arcade-card scanner-modal">
        <div className="modal-header">
          <div>
            <span className="badge-pill badge-gold">仿 Light Wars 識別技術</span>
            <h2>👕 掃描上衣顏色</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="關閉">
            <X size={20} />
          </button>
        </div>

        <p className="helper-text">
          將鏡頭對準自己或隊友的衣服，AI 會在對戰時自動辨識真人並區分隊友與對手！
        </p>

        <div className="scanner-preview">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`scanner-video ${cameraOk ? 'visible' : 'hidden'}`}
          />
          {!cameraOk && (
            <div className="scanner-fallback">
              <Camera size={36} />
              <p>{cameraError || '正在開啟相機...'}</p>
            </div>
          )}
          <div className="scanner-reticle" style={{ borderColor: liveColor.hex }}>
            <Crosshair size={28} color={liveColor.hex} />
          </div>
          {cameraOk && (
            <button
              type="button"
              className="flip-cam-btn"
              onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
            >
              <RefreshCw size={16} /> 切換鏡頭
            </button>
          )}
        </div>

        <div className="scanned-swatch-bar">
          <span className="swatch-dot-lg" style={{ background: liveColor.hex }} />
          <div className="swatch-info">
            <strong>{liveColor.label}</strong>
            <span>
              {liveColor.hex} ・ HSV({liveColor.h}°, {liveColor.s}%, {liveColor.v}%)
            </span>
          </div>
          <button
            type="button"
            className="arcade-btn btn-green btn-sm"
            onClick={() => {
              onSelect(liveColor);
              onClose();
            }}
          >
            <Check size={16} /> 套用此色
          </button>
        </div>

        <div className="preset-section">
          <div className="preset-title">或直接挑選快速代表色：</div>
          <div className="outfit-grid">
            {PRESET_OUTFITS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`outfit-chip ${liveColor.id === item.id ? 'active' : ''}`}
                onClick={() => {
                  setLiveColor(item);
                  onSelect(item);
                  onClose();
                }}
              >
                <span className="swatch-dot" style={{ background: item.hex }} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
