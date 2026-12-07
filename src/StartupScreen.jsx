import React, { useEffect, useState } from "react";

export default function StartupScreen({ onContinue, onSkipSetup }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setReady(true);
    }, 3400);

    return () => clearTimeout(timer);
  }, []);

  const continueToApp = () => {
    if (typeof onContinue === "function") {
      onContinue();
    }
  };

  const skipSetup = () => {
    if (typeof onSkipSetup === "function") {
      onSkipSetup();
    }
  };

  return (
    <main className="sb-startup">
      <style>{`
        html,
        body,
        #root {
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          max-width: none !important;
          min-width: 100vw !important;
          height: 100vh !important;
          height: 100dvh !important;
          min-height: 100vh !important;
          min-height: 100dvh !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: hidden !important;
        }

        * {
          box-sizing: border-box;
        }

        .sb-startup {
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          height: 100vh !important;
          height: 100dvh !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: hidden;
          background: #01040d;
          color: white;
          font-family: Arial, Helvetica, sans-serif;
          z-index: 99999;
        }

        .sb-scene {
          position: absolute;
          inset: 0;
          width: 100vw;
          height: 100vh;
          height: 100dvh;
          overflow: hidden;
          background-image: url("/davabridge-welcome-new.png");
          background-position: center center;
          background-repeat: no-repeat;
          background-size: contain;
          background-color: #01040d;
          isolation: isolate;
        }

        .sb-darkness {
          position: absolute;
          inset: 0;
          z-index: 2;
          pointer-events: none;
          background: linear-gradient(
            rgba(0, 3, 14, 0.78),
            rgba(0, 5, 18, 0.67)
          );
          animation: sbDarknessOff 5.6s ease-in-out forwards;
        }

        @keyframes sbDarknessOff {
          0% { opacity: 1; }
          30% { opacity: 0.78; }
          65% { opacity: 0.38; }
          100% { opacity: 0; }
        }

        .sb-city-light {
          position: absolute;
          inset: 0;
          z-index: 3;
          pointer-events: none;
          background: linear-gradient(
            90deg,
            rgba(0, 170, 255, 0.05) 0%,
            rgba(0, 225, 255, 0.13) 35%,
            rgba(64, 100, 255, 0.12) 65%,
            rgba(181, 48, 255, 0.09) 100%
          );
          mix-blend-mode: screen;
          opacity: 0;
          animation: sbCityOn 5.4s ease-in-out forwards;
        }

        @keyframes sbCityOn {
          0% { opacity: 0; }
          30% { opacity: 0.2; }
          65% { opacity: 0.55; }
          100% { opacity: 0.8; }
        }

        .sb-bridge-light {
          position: absolute;
          z-index: 4;
          left: 0;
          right: 0;
          bottom: 24%;
          height: 26%;
          pointer-events: none;
          opacity: 0;

          background: linear-gradient(
            90deg,
            transparent 0%,
            rgba(0, 213, 255, 0.22) 12%,
            rgba(56, 220, 255, 0.34) 30%,
            rgba(61, 139, 255, 0.34) 55%,
            rgba(155, 74, 255, 0.25) 80%,
            transparent 100%
          );

          filter:
            blur(16px)
            drop-shadow(0 0 14px rgba(0, 225, 255, 0.55));

          transform: scaleX(0);
          transform-origin: left center;

          animation:
            sbBridgeConnect
            3s
            linear
            .25s
            forwards;
        }

        @keyframes sbBridgeConnect {
          from {
            opacity: .12;
            transform: scaleX(0);
          }

          to {
            opacity: 1;
            transform: scaleX(1);
          }
        }

        .sb-connected {
          position: absolute;
          z-index: 5;
          left: 0;
          right: 0;
          bottom: 25%;
          height: 22%;
          pointer-events: none;

          background: linear-gradient(
            90deg,
            transparent,
            rgba(0, 229, 255, 0.14),
            rgba(81, 154, 255, 0.18),
            rgba(171, 70, 255, 0.12),
            transparent
          );

          filter: blur(12px);
          opacity: 0;

          animation:
            sbConnectedOn
            1.2s
            ease
            5.1s
            forwards;
        }

        @keyframes sbConnectedOn {
          to {
            opacity: 1;
          }
        }

        .sb-brand {
          position: absolute;
          z-index: 15;
          left: 50%;
          top: 47%;

          transform:
            translate(-50%, -50%)
            scale(0.88);

          text-align: center;
          white-space: nowrap;
          opacity: 0;
          pointer-events: none;

          animation:
            sbBrandCrossBridge
            4.8s
            cubic-bezier(.22,.8,.28,1)
            0.6s
            forwards;
        }

        .sb-brand-title {
          margin: 0;
          display: inline-block;

          font-size: clamp(42px, 7vw, 100px);
          font-weight: 900;
          letter-spacing: clamp(3px, 0.6vw, 10px);
          line-height: 1;
          text-transform: uppercase;

          color: transparent;
          -webkit-text-fill-color: transparent;
          background-image: linear-gradient(
            90deg,
            #38bdf8 0%,
            #67e8f9 20%,
            #ffffff 42%,
            #8b5cf6 64%,
            #22d3ee 82%,
            #38bdf8 100%
          );

          background-size: 220% 100%;
          background-position: 100% 50%;

          -webkit-background-clip: text;
          background-clip: text;

          animation:
            sbDavaBridgeGlow
            5s
            ease-in-out
            5.4s
            infinite;

          filter:
            drop-shadow(1px 1px 0 #397da7)
            drop-shadow(2px 2px 0 #286487)
            drop-shadow(3px 3px 0 #1c4c70)
            drop-shadow(4px 4px 0 #123652)
            drop-shadow(5px 5px 0 #0a2038)
            drop-shadow(8px 10px 7px rgba(0, 0, 0, 0.7))
            drop-shadow(0 0 8px rgba(34, 211, 238, 0.45))
            drop-shadow(0 0 18px rgba(37, 99, 235, 0.28));
        }

        @keyframes sbDavaBridgeGlow {
          0%, 100% {
            background-position: 100% 50%;
          }

          50% {
            background-position: 0% 50%;
          }
        } 5% { background-position: 100% 50%; } 90% { background-position: 0% 50%; } 100% { background-position: 0% 50%; } }


        .sb-tagline {
          margin: 12px 0 0;
          color: #dffaff;

          font-size: clamp(12px, 1.4vw, 20px);
          font-weight: 700;
          letter-spacing: 2px;
          line-height: 1.4;

          text-shadow:
            0 0 6px #22d3ee,
            0 0 14px rgba(34, 211, 238, 0.7),
            0 0 22px rgba(139, 92, 246, 0.55);
        }

        .sb-brand-line {
          width: 75%;
          height: 3px;
          margin: 17px auto 0;
          border-radius: 50%;

          background: linear-gradient(
            90deg,
            transparent,
            #22d3ee,
            #ffffff,
            #8b5cf6,
            transparent
          );

          box-shadow:
            0 0 10px #22d3ee,
            0 0 20px #6366f1,
            0 0 30px #8b5cf6;
        }

        @keyframes sbBrandCrossBridge {
          0% {
            opacity: 0;
            transform:
              translate(-145%, 28%)
              scale(0.62);
            filter: blur(8px) brightness(.65);
          }

          12% {
            opacity: 1;
          }

          40% {
            opacity: 1;
            transform:
              translate(-95%, 12%)
              scale(0.72);
            filter: blur(1px) brightness(1.05);
          }

          72% {
            opacity: 1;
            transform:
              translate(-62%, -18%)
              scale(0.88);
            filter:
              blur(0)
              brightness(1.22)
              drop-shadow(0 0 14px rgba(34,211,238,.55));
          }

          88% {
            opacity: 1;
            transform:
              translate(-47%, -52%)
              scale(1.04);
          }

          100% {
            opacity: 1;
            transform:
              translate(-50%, -50%)
              scale(1);
            filter:
              blur(0)
              brightness(1);
          }
        }

        .sb-actions {
          position: absolute;
          z-index: 20;
          left: 50%;
          bottom: 5%;

          transform: translateX(-50%);

          width: min(
            330px,
            calc(
              100vw -
              max(16px, env(safe-area-inset-left, 0px)) -
              max(16px, env(safe-area-inset-right, 0px))
            )
          );

          display: flex;
          flex-direction: column;
          gap: 10px;

          opacity: 0;
          pointer-events: none;

          transition:
            opacity 0.6s ease,
            transform 0.6s ease;
        }

        .sb-actions.visible {
          opacity: 1;
          pointer-events: auto;
        }

        .sb-continue,
        .sb-skip {
          width: 100%;
          border-radius: 14px;
          cursor: pointer;
          font-weight: 800;
          letter-spacing: 0.8px;
        }

        .sb-continue {
          padding: 14px 30px;

          border:
            1px solid
            rgba(91, 235, 255, 0.9);

          background: rgba(2, 9, 24, 0.84);

          color: #67e8f9;
          font-size: 18px;

          box-shadow:
            0 0 12px rgba(34, 211, 238, 0.35),
            inset 0 0 10px rgba(34, 211, 238, 0.08);
        }

        .sb-continue:hover {
          background: rgba(7, 55, 88, 0.95);

          box-shadow:
            0 0 15px rgba(34, 211, 238, 0.75),
            0 0 30px rgba(91, 79, 255, 0.3);
        }

        .sb-skip {
          padding: 11px 20px;

          border:
            1px solid
            rgba(148, 163, 184, 0.4);

          background: rgba(2, 9, 24, 0.7);

          color: #cbd5e1;
          font-size: 13px;
        }

        .sb-skip:hover {
          color: #ffffff;

          border-color:
            rgba(103, 232, 249, 0.75);

          background:
            rgba(15, 23, 42, 0.9);
        }

        .sb-continue:focus-visible,
        .sb-skip:focus-visible {
          outline:
            3px solid #67e8f9;

          outline-offset: 4px;
        }

        /* DAVABRIDGE ORIGINAL BRIDGE-CROSSING ANIMATION */

        .sb-brand {
          opacity: 0;

          animation:
            sbDavaBridgeDepth 3s linear .25s forwards;
        }

        .sb-brand-title {
          background-image: linear-gradient(
            90deg,
            #38bdf8 0%,
            #67e8f9 20%,
            #ffffff 42%,
            #8b5cf6 64%,
            #22d3ee 82%,
            #38bdf8 100%
          );

          background-size: 220% 100%;
          background-position: 100% 50%;

          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          -webkit-text-fill-color: transparent;

          animation:
            sbDavaBridgeNeon
            3.2s
            ease-in-out
            infinite;

          filter:
            drop-shadow(0 0 6px rgba(103,232,249,.75))
            drop-shadow(0 0 16px rgba(34,211,238,.45))
            drop-shadow(0 8px 10px rgba(0,0,0,.72));
        }

        .sb-tagline,
        .sb-brand-line {
          opacity: 0;

          animation:
            sbWelcomeDetails
            .55s
            ease-out
            3.0s
            forwards;
        }

        @keyframes sbDavaBridgeDepth {
          from {
            opacity: 0;
            transform:
              translate3d(-50%, -50%, 0)
              scale(.18);
          }

          to {
            opacity: 1;
            transform:
              translate3d(-50%, -50%, 0)
              scale(1);
          }
        }

        @keyframes sbDavaBridgeNeon {
          0%,
          100% {
            background-position: 100% 50%;
          }

          50% {
            background-position: 0% 50%;
          }
        }

        @keyframes sbWelcomeDetails {
          0% {
            opacity: 0;
            transform: translateY(8px);
          }

          100% {
            opacity: 1;
            transform: translateY(0);
          }
        }
        /* MATCHING DAVABRIDGE GLOW MOTION */

        .sb-bridge-light {
          left: 50%;
          right: auto;
          bottom: 24%;
          width: 100%;
          height: 26%;

          transform-origin: center center;

          background: radial-gradient(
            ellipse at center,
            rgba(255,255,255,.24) 0%,
            rgba(103,232,249,.30) 20%,
            rgba(34,211,238,.24) 42%,
            rgba(139,92,246,.17) 65%,
            transparent 78%
          );

          filter:
            blur(14px)
            drop-shadow(0 0 16px rgba(34,211,238,.45));

          animation:
            sbGlowApproach
            3s
            linear
            .25s
            forwards;
        }

        @keyframes sbGlowApproach {
          from {
            opacity: .10;
            transform:
              translate3d(-50%, 0, 0)
              scale(.18);
          }

          to {
            opacity: 1;
            transform:
              translate3d(-50%, 0, 0)
              scale(1);
          }
        }
        @media (max-width: 700px) {
          .sb-scene {
            background-position: center center;
          }

          .sb-brand {
            top: 44%;
            width: calc(100vw - 30px);
            white-space: normal;
          }

          .sb-brand-title {
            font-size: clamp(30px, 10vw, 54px);
            letter-spacing: 3px;
          }

          .sb-tagline {
            font-size: clamp(11px, 3.5vw, 16px);
            letter-spacing: 1px;
          }

          .sb-actions {
            bottom: max(
              4%,
              calc(env(safe-area-inset-bottom, 0px) + 10px)
            );
          }

          .sb-continue {
            padding: 12px 24px;
            font-size: 16px;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .sb-darkness,
          .sb-city-light,
          .sb-bridge-light,
          .sb-connected,
          .sb-brand {
            animation-duration: 0.01ms !important;
            animation-delay: 0s !important;
          }

          .sb-brand-title {
            animation: none !important;
            background-image: none;
            color: #4eb5e8;
            -webkit-text-fill-color: #4eb5e8;
          }
        }
      `}</style>

      <section
        className="sb-scene"
        aria-label="DavaBridge startup"
      >
        <div className="sb-darkness" />
        <div className="sb-city-light" />
        <div className="sb-bridge-light" />
        <div className="sb-connected" />

        <div
          className="sb-brand"
          aria-label="DavaBridge"
        >
          <h1 className="sb-brand-title">
            DAVABRIDGE
          </h1>

          <p className="sb-tagline">
            Connect your platforms. Bring your chats together.
          </p>

          <div className="sb-brand-line" />
        </div>

        <div
          className={`sb-actions ${ready ? "visible" : ""}`}
        >
          <button
            type="button"
            className="sb-continue"
            onClick={continueToApp}
          >
            CONTINUE
          </button>

          <button
            type="button"
            className="sb-skip"
            onClick={skipSetup}
          >
            SKIP SETUP FOR NOW
          </button>
        </div>
      </section>
    </main>
  );
}













