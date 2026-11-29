import React, { useState } from 'react';
import { Eye, Hash, HelpCircle, Wand2 } from 'lucide-react';
import { ConverterView, type ConverterSeedPayload } from './components/ConverterView';
import { InstallGuideModal } from './components/InstallGuideModal';
import { SlotFinderView } from './components/SlotFinderView';
import { ViewerInspectorView } from './components/ViewerInspectorView';
import type { ConversionResult } from './engine/types';

type ActiveTab = 'converter' | 'viewer' | 'slot-finder';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('converter');
  const [guideOpen, setGuideOpen] = useState(false);
  const [viewerIncoming, setViewerIncoming] = useState<ConversionResult | null>(null);
  const [converterSeed, setConverterSeed] = useState<ConverterSeedPayload | null>(null);

  const handleInspectResult = (result: ConversionResult) => {
    setViewerIncoming(result);
    setActiveTab('viewer');
  };

  const handleSendToConverter = (payload: ConverterSeedPayload) => {
    setConverterSeed(payload);
    setActiveTab('converter');
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-surface-0 text-slate-100 overflow-hidden">
      {/* Top Studio Header Bar */}
      <header className="h-14 shrink-0 px-3 sm:px-5 bg-surface-1/95 border-b border-white/[0.08] flex items-center justify-between gap-3 z-30">
        {/* Brand */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-pitch-400 to-emerald-600 flex items-center justify-center shadow-lg shadow-pitch-500/20 shrink-0">
            <svg viewBox="0 0 24 24" className="w-5 h-5 text-surface-0" fill="none" stroke="currentColor" strokeWidth="2.2">
              <circle cx="12" cy="12" r="9.5" />
              <polygon points="12,7.2 16.5,10.5 14.8,15.8 9.2,15.8 7.5,10.5" fill="currentColor" />
              <line x1="12" y1="2.5" x2="12" y2="7.2" />
              <line x1="21" y1="9" x2="16.5" y2="10.5" />
              <line x1="17.5" y1="19.5" x2="14.8" y2="15.8" />
              <line x1="6.5" y1="19.5" x2="9.2" y2="15.8" />
              <line x1="3" y1="9" x2="7.5" y2="10.5" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-white truncate">
                RX3 Ball Studio
              </h1>
              <span className="hidden md:inline-block px-1.5 py-0.5 rounded bg-pitch-500/15 border border-pitch-500/30 text-[10px] font-mono font-medium text-pitch-300">
                FIFA 16 Mobile
              </span>
            </div>
            <p className="hidden sm:block text-[10px] text-slate-500 font-mono truncate">
              Anything → .RX3 Converter · 3D Viewer · Binary Inspector
            </p>
          </div>
        </div>

        {/* Center Navigation Tabs */}
        <nav className="flex items-center p-1 rounded-xl bg-surface-0 border border-white/[0.08]">
          {(
            [
              { id: 'converter', label: 'Convert to .RX3', shortLabel: 'Convert', icon: Wand2 },
              { id: 'viewer', label: '3D Viewer & Inspector', shortLabel: '3D Viewer', icon: Eye },
              { id: 'slot-finder', label: 'Slot Finder', shortLabel: 'Slots', icon: Hash },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
                  active
                    ? 'bg-surface-2 text-pitch-400 border border-pitch-500/30 shadow-sm'
                    : 'text-slate-400 hover:text-slate-100 border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">{item.label}</span>
                <span className="md:hidden">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Utility Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 border border-white/10 text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1.5 transition"
          >
            <HelpCircle className="w-3.5 h-3.5 text-pitch-400" />
            <span className="hidden sm:inline">Guide</span>
          </button>
        </div>
      </header>

      {/* Active Workspace */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'converter' && (
          <ConverterView
            seedPayload={converterSeed}
            onInspectResult={handleInspectResult}
          />
        )}
        {activeTab === 'viewer' && (
          <ViewerInspectorView
            incomingResult={viewerIncoming}
            onSendToConverter={handleSendToConverter}
          />
        )}
        {activeTab === 'slot-finder' && <SlotFinderView />}
      </main>

      <InstallGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}

export default App;
