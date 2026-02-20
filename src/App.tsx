/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useCallback, useRef } from 'react';
import WebApp from '@twa-dev/sdk';
import { 
  User, 
  Gamepad2, 
  ClipboardList, 
  Users, 
  Trophy, 
  ExternalLink,
  CheckCircle2,
  Coins,
  ArrowLeft,
  RefreshCcw,
  PlayCircle,
  Search,
  UserPlus,
  Settings,
  Wallet
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { io, Socket } from 'socket.io-client';
import { TonConnectUIProvider, TonConnectButton, useTonConnectUI, useTonWallet } from '@tonconnect/ui-react';

// --- Types ---
interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

interface AppUser {
  id: string;
  username: string;
  first_name: string;
  last_name: string;
  points: number;
  inviter_id?: string;
  is_owner?: boolean;
  last_ad_at?: string;
}

interface Task {
  id: string;
  title: string;
  reward: number;
  link: string;
  type: 'channel' | 'group' | 'ad' | 'video';
}

const BOT_USERNAME = 'Money_Myanmar_2026bot';

// --- Uno Game Logic ---
type CardColor = 'red' | 'blue' | 'green' | 'yellow';
type CardValue = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'Skip' | 'Reverse' | '+2';

interface Card {
  id: string;
  color: CardColor;
  value: CardValue;
}

const COLORS: CardColor[] = ['red', 'blue', 'green', 'yellow'];
const VALUES: CardValue[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'Skip', 'Reverse', '+2'];

const createDeck = (): Card[] => {
  const deck: Card[] = [];
  COLORS.forEach(color => {
    VALUES.forEach(value => {
      deck.push({ id: Math.random().toString(36).substr(2, 9), color, value });
    });
  });
  return deck.sort(() => Math.random() - 0.5);
};

// --- Components ---

const GlassCard = ({ children, className = "", ...props }: { children: React.ReactNode, className?: string, [key: string]: any }) => (
  <div className={`bg-white/20 backdrop-blur-xl border border-white/30 rounded-3xl shadow-xl ${className}`} {...props}>
    {children}
  </div>
);

const NavItem = ({ icon: Icon, label, active, onClick }: { icon: any, label: string, active: boolean, onClick: () => void }) => (
  <button 
    onClick={onClick}
    className={`flex flex-col items-center justify-center gap-1 transition-all duration-300 ${active ? 'text-white scale-110' : 'text-white/50 hover:text-white/80'}`}
  >
    <div className={`p-2 rounded-xl ${active ? 'bg-white/20' : ''}`}>
      <Icon size={24} />
    </div>
    <span className="text-[10px] font-medium uppercase tracking-wider">{label}</span>
  </button>
);

const AdTimer = ({ lastAdAt, onComplete }: { lastAdAt?: string, onComplete: () => void }) => {
  const [timeLeft, setTimeLeft] = useState(0);

  useEffect(() => {
    const calculateTimeLeft = () => {
      if (!lastAdAt) return 0;
      const lastAd = new Date(lastAdAt).getTime();
      const now = new Date().getTime();
      const diff = now - lastAd;
      const fiveMinutes = 5 * 60 * 1000;
      const remaining = Math.max(0, fiveMinutes - diff);
      return Math.floor(remaining / 1000);
    };

    setTimeLeft(calculateTimeLeft());

    const timer = setInterval(() => {
      const remaining = calculateTimeLeft();
      setTimeLeft(remaining);
      if (remaining === 0) clearInterval(timer);
    }, 1000);

    return () => clearInterval(timer);
  }, [lastAdAt]);

  if (timeLeft > 0) {
    const minutes = Math.floor(timeLeft / 60);
    const seconds = timeLeft % 60;
    return (
      <div className="bg-white/10 px-3 py-1.5 rounded-xl text-[10px] font-mono text-white/50">
        {minutes}:{seconds.toString().padStart(2, '0')}
      </div>
    );
  }

  return (
    <button 
      onClick={onComplete}
      className="bg-white text-blue-600 px-4 py-1.5 rounded-xl text-xs font-bold shadow-lg hover:scale-105 active:scale-95 transition-all"
    >
      WATCH
    </button>
  );
};

function AppContent() {
  const [activeTab, setActiveTab] = useState('profile');
  const [user, setUser] = useState<AppUser | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [completedTasks, setCompletedTasks] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [ownerStats, setOwnerStats] = useState<{ totalRevenue: number, ownerWallet: string } | null>(null);

  const wallet = useTonWallet();
  const [tonConnectUI] = useTonConnectUI();

  useEffect(() => {
    if (wallet && user?.is_owner) {
      fetch('/api/owner/wallet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet: wallet.account.address })
      });
    }
  }, [wallet, user]);

  // Uno Game State
  const [gameMode, setGameMode] = useState<'none' | '1p' | '2p'>('none');
  const [gameActive, setGameActive] = useState(false);
  const [deck, setDeck] = useState<Card[]>([]);
  const [playerHand, setPlayerHand] = useState<Card[]>([]);
  const [botHand, setBotHand] = useState<Card[]>([]);
  const [opponentHandCount, setOpponentHandCount] = useState(7);
  const [discardPile, setDiscardPile] = useState<Card[]>([]);
  const [gameStatus, setGameStatus] = useState<'playing' | 'won' | 'lost' | 'waiting'>('playing');
  const [isMyTurn, setIsMyTurn] = useState(true);
  const [roomId, setRoomId] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    WebApp.ready();
    WebApp.expand();

    const tgUser = WebApp.initDataUnsafe.user as TelegramUser;
    const startParam = WebApp.initDataUnsafe.start_param;

    const syncUser = async (retries = 3) => {
      try {
        const res = await fetch('/api/user/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: tgUser?.id || 12345,
            username: tgUser?.username || 'Guest',
            first_name: tgUser?.first_name || 'Anonymous',
            last_name: tgUser?.last_name || '',
            inviter_id: startParam
          })
        });
        if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
        const data = await res.json();
        setUser(data);

        const tasksRes = await fetch('/api/tasks');
        setTasks(await tasksRes.json());

        const completedRes = await fetch(`/api/user/${data.id}/tasks`);
        setCompletedTasks(await completedRes.json());

        // If owner, fetch owner stats
        if (data.is_owner) {
          const statsRes = await fetch('/api/owner/stats');
          setOwnerStats(await statsRes.json());
        }

        setLoading(false);
      } catch (e) {
        console.error("Sync attempt failed", e);
        if (retries > 0) {
          setTimeout(() => syncUser(retries - 1), 2000);
        } else {
          setLoading(false);
          WebApp.showAlert("Connection failed. Please check your internet.");
        }
      }
    };

    syncUser();

    socketRef.current = io();
    socketRef.current.on('match_found', (gameState) => {
      setRoomId(gameState.roomId);
      setGameStatus('playing');
      setGameActive(true);
      
      const newDeck = createDeck();
      const pHand = newDeck.splice(0, 7);
      const firstDiscard = newDeck.splice(0, 1)[0];
      
      setDeck(newDeck);
      setPlayerHand(pHand);
      setOpponentHandCount(7);
      setDiscardPile([firstDiscard]);
      
      const myIndex = gameState.players.findIndex((p: any) => p.id === tgUser?.id?.toString());
      setIsMyTurn(myIndex === 0);

      if (myIndex === 0) {
        socketRef.current?.emit('game_action', {
          roomId: gameState.roomId,
          action: 'init_game',
          payload: { deck: newDeck, discard: firstDiscard }
        });
      }
    });

    socketRef.current.on('opponent_action', ({ action, payload }) => {
      if (action === 'init_game') {
        setDeck(payload.deck);
        setDiscardPile([payload.discard]);
      } else if (action === 'play_card') {
        setDiscardPile(prev => [...prev, payload.card]);
        setOpponentHandCount(payload.handCount);
        setIsMyTurn(true);
        if (payload.handCount === 0) endGame('lost');
      } else if (action === 'draw_card') {
        setOpponentHandCount(payload.handCount);
        setDeck(prev => prev.slice(1));
        setIsMyTurn(true);
      }
    });

    return () => {
      socketRef.current?.disconnect();
    };
  }, []);

  const completeTask = async (taskId: string, link: string) => {
    if (completedTasks.includes(taskId)) return;
    WebApp.openLink(link);
    setTimeout(async () => {
      try {
        const res = await fetch('/api/tasks/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: user?.id, task_id: taskId })
        });
        const data = await res.json();
        if (data.success) {
          setCompletedTasks(prev => [...prev, taskId]);
          setUser(prev => prev ? { ...prev, points: prev.points + data.reward } : null);
          WebApp.showAlert(`Task completed! You earned ${data.reward} points.`);
        }
      } catch (e) {
        WebApp.showAlert("Failed to verify task. Try again later.");
      }
    }, 2000);
  };

  const startUno1P = () => {
    const newDeck = createDeck();
    const pHand = newDeck.splice(0, 7);
    const bHand = newDeck.splice(0, 7);
    const firstDiscard = newDeck.splice(0, 1)[0];

    setDeck(newDeck);
    setPlayerHand(pHand);
    setBotHand(bHand);
    setDiscardPile([firstDiscard]);
    setGameActive(true);
    setGameStatus('playing');
    setIsMyTurn(true);
    setGameMode('1p');
  };

  const startUno2P = () => {
    setGameMode('2p');
    setGameStatus('waiting');
    socketRef.current?.emit('join_matchmaking', { userId: user?.id, username: user?.username });
  };

  const playCard = (card: Card) => {
    if (!isMyTurn) return;
    const topCard = discardPile[discardPile.length - 1];
    if (card.color === topCard.color || card.value === topCard.value) {
      const newHand = playerHand.filter(c => c.id !== card.id);
      setPlayerHand(newHand);
      setDiscardPile(prev => [...prev, card]);

      if (newHand.length === 0) {
        endGame('won');
        if (gameMode === '2p') {
          socketRef.current?.emit('game_action', {
            roomId,
            action: 'play_card',
            payload: { card, handCount: 0 }
          });
        }
        return;
      }

      if (gameMode === '1p') {
        setIsMyTurn(false);
        setTimeout(() => botTurn(card), 800);
      } else {
        setIsMyTurn(false);
        socketRef.current?.emit('game_action', {
          roomId,
          action: 'play_card',
          payload: { card, handCount: newHand.length }
        });
      }
    }
  };

  const drawCard = () => {
    if (!isMyTurn || deck.length === 0) return;
    const newCard = deck[0];
    const newHand = [...playerHand, newCard];
    setPlayerHand(newHand);
    setDeck(prev => prev.slice(1));
    
    if (gameMode === '1p') {
      setIsMyTurn(false);
      setTimeout(() => botTurn(discardPile[discardPile.length - 1]), 800);
    } else {
      setIsMyTurn(false);
      socketRef.current?.emit('game_action', {
        roomId,
        action: 'draw_card',
        payload: { handCount: newHand.length }
      });
    }
  };

  const botTurn = (currentTop: Card) => {
    const specialCards = botHand.filter(c => (c.value === '+2' || c.value === 'Skip' || c.value === 'Reverse') && (c.color === currentTop.color || c.value === currentTop.value));
    const normalCards = botHand.filter(c => c.color === currentTop.color || c.value === currentTop.value);
    const playable = specialCards.length > 0 ? specialCards[0] : normalCards[0];

    if (playable) {
      const newBotHand = botHand.filter(c => c.id !== playable.id);
      setBotHand(newBotHand);
      setDiscardPile(prev => [...prev, playable]);
      if (newBotHand.length === 0) {
        endGame('lost');
      } else {
        setIsMyTurn(true);
      }
    } else {
      if (deck.length > 0) {
        const drawn = deck[0];
        setBotHand(prev => [...prev, drawn]);
        setDeck(prev => prev.slice(1));
      }
      setIsMyTurn(true);
    }
  };

  const endGame = async (result: 'won' | 'lost') => {
    setGameStatus(result);
    if (result === 'won') {
      const reward = gameMode === '2p' ? 500 : 200;
      await fetch('/api/game/reward', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: user?.id, points: reward })
      });
      setUser(prev => prev ? { ...prev, points: prev.points + reward } : null);
      WebApp.showAlert(`You won! +${reward} points`);
    } else {
      WebApp.showAlert("You lost! Better luck next time.");
    }
    setTimeout(() => {
      setGameActive(false);
      setGameMode('none');
    }, 2000);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center">
        <div className="animate-spin text-white">
          <RefreshCcw size={48} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#74ebd5] to-[#acb6e5] text-white font-sans selection:bg-white/30">
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-64 h-64 bg-white/10 rounded-full blur-3xl animate-pulse" />
        <div className="absolute bottom-[-10%] right-[-10%] w-96 h-96 bg-white/10 rounded-full blur-3xl animate-pulse delay-700" />
      </div>

      <main className="relative z-10 p-6 pb-24 max-w-md mx-auto">
        <AnimatePresence mode="wait">
          {activeTab === 'profile' && (
            <motion.div key="profile" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <GlassCard className="p-8 text-center">
                <div className="w-24 h-24 bg-gradient-to-tr from-white/30 to-white/10 rounded-full mx-auto mb-4 flex items-center justify-center border-2 border-white/50 shadow-inner">
                  <User size={48} className="text-white" />
                </div>
                <h1 className="text-2xl font-bold mb-1">{user?.first_name} {user?.last_name}</h1>
                <p className="text-white/60 text-sm mb-4">@{user?.username}</p>
                <div className="flex items-center justify-center gap-2 bg-white/10 py-2 px-4 rounded-2xl inline-flex">
                  <Coins className="text-yellow-300" size={20} />
                  <span className="text-xl font-bold">{user?.points.toLocaleString()}</span>
                </div>

                <div className="mt-6 pt-6 border-t border-white/10 flex flex-col items-center gap-4">
                  <TonConnectButton />
                  {wallet && (
                    <p className="text-[10px] text-white/50 font-mono">
                      Connected: {wallet.account.address.slice(0, 6)}...{wallet.account.address.slice(-4)}
                    </p>
                  )}
                </div>
              </GlassCard>

              {user?.is_owner && (
                <GlassCard className="p-6 space-y-4 border-yellow-400/30">
                  <div className="flex items-center gap-2 text-yellow-300">
                    <Settings size={20} />
                    <h2 className="font-bold uppercase tracking-widest text-sm">Owner Panel</h2>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="bg-white/10 p-3 rounded-xl">
                      <p className="text-[10px] text-white/50 uppercase">Total Revenue</p>
                      <p className="text-lg font-bold">{ownerStats?.totalRevenue} TON</p>
                    </div>
                    <div className="bg-white/10 p-3 rounded-xl">
                      <p className="text-[10px] text-white/50 uppercase">Status</p>
                      <p className="text-lg font-bold text-green-400">Active</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => WebApp.showAlert("Revenue is automatically sent to your connected TON wallet.")}
                    className="w-full bg-yellow-400 text-black font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2"
                  >
                    <Wallet size={16} /> WITHDRAW REVENUE
                  </button>
                </GlassCard>
              )}

              <div className="grid grid-cols-2 gap-4">
                <GlassCard className="p-4 flex flex-col items-center gap-2">
                  <Trophy className="text-yellow-300" />
                  <span className="text-xs uppercase font-bold text-white/50">Rank</span>
                  <span className="text-lg font-bold">#1,234</span>
                </GlassCard>
                <GlassCard className="p-4 flex flex-col items-center gap-2">
                  <Users className="text-blue-300" />
                  <span className="text-xs uppercase font-bold text-white/50">Friends</span>
                  <span className="text-lg font-bold">12</span>
                </GlassCard>
              </div>
            </motion.div>
          )}

          {activeTab === 'game' && (
            <motion.div key="game" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="h-full">
              {gameMode === 'none' ? (
                <GlassCard className="p-8 text-center space-y-6">
                  <div className="w-20 h-20 bg-white/20 rounded-3xl mx-auto flex items-center justify-center shadow-lg">
                    <Gamepad2 size={40} />
                  </div>
                  <h2 className="text-2xl font-bold">Uno Mini</h2>
                  <p className="text-white/70">Choose your game mode</p>
                  <div className="space-y-3">
                    <button onClick={startUno1P} className="w-full bg-white text-blue-600 font-bold py-4 rounded-2xl shadow-xl hover:bg-blue-50 transition-all flex items-center justify-center gap-2">
                      <User size={20} /> 1 PLAYER (VS BOT)
                    </button>
                    <button onClick={startUno2P} className="w-full bg-white/10 text-white font-bold py-4 rounded-2xl border border-white/20 hover:bg-white/20 transition-all flex items-center justify-center gap-2">
                      <Users size={20} /> 2 PLAYERS (ONLINE)
                    </button>
                  </div>
                </GlassCard>
              ) : gameStatus === 'waiting' ? (
                <GlassCard className="p-8 text-center space-y-6">
                  <div className="animate-bounce w-20 h-20 bg-white/20 rounded-full mx-auto flex items-center justify-center">
                    <Search size={40} />
                  </div>
                  <h2 className="text-2xl font-bold">Finding Opponent...</h2>
                  <p className="text-white/70">Searching for other online players</p>
                  <button onClick={() => { setGameMode('none'); setGameStatus('playing'); }} className="text-white/50 text-sm underline">Cancel</button>
                </GlassCard>
              ) : (
                <div className="space-y-4">
                  <div className="flex justify-between items-center mb-4">
                    <button onClick={() => { setGameActive(false); setGameMode('none'); }} className="p-2 bg-white/10 rounded-xl">
                      <ArrowLeft size={20} />
                    </button>
                    <div className="bg-white/10 px-4 py-1 rounded-full text-xs font-bold">
                      {gameMode === '1p' ? `BOT CARDS: ${botHand.length}` : `OPPONENT: ${opponentHandCount}`}
                    </div>
                  </div>

                  <div className="flex justify-center py-8">
                    <div className={`w-24 h-36 rounded-xl border-4 border-white/50 shadow-2xl flex items-center justify-center text-2xl font-black transition-all duration-500`} style={{ backgroundColor: discardPile[discardPile.length - 1].color }}>
                      {discardPile[discardPile.length - 1].value}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <p className="text-xs font-bold text-white/50 uppercase tracking-widest">Your Hand</p>
                      {isMyTurn && <span className="text-[10px] bg-yellow-400 text-black px-2 py-0.5 rounded-full font-black animate-pulse">YOUR TURN</span>}
                    </div>
                    <div className="flex overflow-x-auto gap-2 pb-4 scrollbar-hide">
                      {playerHand.map(card => (
                        <button key={card.id} onClick={() => playCard(card)} disabled={!isMyTurn} className={`flex-shrink-0 w-16 h-24 rounded-lg border-2 border-white/30 shadow-lg flex items-center justify-center text-lg font-bold transition-all ${isMyTurn ? 'hover:-translate-y-2' : 'opacity-50'}`} style={{ backgroundColor: card.color }}>
                          {card.value}
                        </button>
                      ))}
                      <button onClick={drawCard} disabled={!isMyTurn} className={`flex-shrink-0 w-16 h-24 rounded-lg bg-white/10 border-2 border-dashed border-white/30 flex items-center justify-center ${!isMyTurn && 'opacity-50'}`}>
                        +
                      </button>
                    </div>
                  </div>

                  {gameStatus !== 'playing' && gameStatus !== 'waiting' && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
                      <GlassCard className="p-8 text-center">
                        <h3 className="text-3xl font-black mb-4">{gameStatus === 'won' ? 'VICTORY!' : 'DEFEAT'}</h3>
                        <p className="mb-6">{gameStatus === 'won' ? `+${gameMode === '2p' ? 500 : 200} Points earned` : 'Better luck next time'}</p>
                      </GlassCard>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          )}

          {activeTab === 'tasks' && (
            <motion.div key="tasks" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-4">
              <div className="flex justify-between items-center px-2">
                <h2 className="text-xl font-bold">Daily Tasks</h2>
                <div className="bg-white/10 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-tighter">
                  Earn Points
                </div>
              </div>

              {/* 5-Minute Ad Reward */}
              <GlassCard className="p-5 border-blue-400/30 bg-gradient-to-r from-blue-500/10 to-purple-500/10">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-blue-500/20 rounded-2xl flex items-center justify-center text-blue-300">
                      <PlayCircle size={28} />
                    </div>
                    <div>
                      <h3 className="font-bold">Watch Ad Video</h3>
                      <p className="text-[10px] text-white/50">Available every 5 minutes</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="flex items-center gap-1 text-yellow-300 font-bold mb-1">
                      <Coins size={14} />
                      <span>+100</span>
                    </div>
                    <AdTimer lastAdAt={user?.last_ad_at} onComplete={async () => {
                      try {
                        const res = await fetch('/api/user/ad-reward', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ user_id: user?.id })
                        });
                        const data = await res.json();
                        if (data.success) {
                          setUser(prev => prev ? { ...prev, points: prev.points + data.reward, last_ad_at: data.last_ad_at } : null);
                          WebApp.showAlert(`Success! You earned ${data.reward} points.`);
                        } else {
                          WebApp.showAlert(data.error || "Failed to get reward.");
                        }
                      } catch (e) {
                        WebApp.showAlert("Connection error.");
                      }
                    }} />
                  </div>
                </div>
              </GlassCard>

              {tasks.map(task => (
                <GlassCard key={task.id} className="p-4 flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-white/10 rounded-2xl flex items-center justify-center">
                      {task.type === 'channel' ? <Users size={24} /> : task.type === 'video' ? <PlayCircle size={24} /> : <ExternalLink size={24} />}
                    </div>
                    <div>
                      <h3 className="font-bold">{task.title}</h3>
                      <div className="flex items-center gap-1 text-yellow-300 text-sm font-bold">
                        <Coins size={14} />
                        <span>+{task.reward}</span>
                      </div>
                    </div>
                  </div>
                  <button onClick={() => completeTask(task.id, task.link)} disabled={completedTasks.includes(task.id)} className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${completedTasks.includes(task.id) ? 'bg-green-500/50 text-white cursor-default' : 'bg-white text-blue-600 hover:scale-105 active:scale-95'}`}>
                    {completedTasks.includes(task.id) ? <CheckCircle2 size={20} /> : 'GO'}
                  </button>
                </GlassCard>
              ))}
            </motion.div>
          )}
          {activeTab === 'inviter' && (
            <motion.div key="inviter" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <GlassCard className="p-8 text-center space-y-4">
                <div className="w-20 h-20 bg-blue-500/20 rounded-full mx-auto flex items-center justify-center">
                  <UserPlus size={40} className="text-blue-300" />
                </div>
                <h2 className="text-2xl font-bold">Invite Friends</h2>
                <p className="text-white/70">Earn 500 points for every friend you invite!</p>
                <div className="bg-white/10 p-4 rounded-2xl break-all text-xs font-mono border border-white/20">
                  {`https://t.me/${BOT_USERNAME}?start=${user?.id}`}
                </div>
                <button onClick={() => { const link = `https://t.me/share/url?url=https://t.me/${BOT_USERNAME}?start=${user?.id}&text=Join this awesome app and earn points!`; WebApp.openTelegramLink(link); }} className="w-full bg-white text-blue-600 font-bold py-4 rounded-2xl shadow-xl">
                  SHARE LINK
                </button>
              </GlassCard>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <nav className="fixed bottom-6 left-6 right-6 z-50">
        <GlassCard className="flex justify-around items-center py-3 px-2">
          <NavItem icon={User} label="Profile" active={activeTab === 'profile'} onClick={() => setActiveTab('profile')} />
          <NavItem icon={Gamepad2} label="Game" active={activeTab === 'game'} onClick={() => setActiveTab('game')} />
          <NavItem icon={ClipboardList} label="Task" active={activeTab === 'tasks'} onClick={() => setActiveTab('tasks')} />
          <NavItem icon={Users} label="Inviter" active={activeTab === 'inviter'} onClick={() => setActiveTab('inviter')} />
        </GlassCard>
      </nav>
    </div>
  );
}

export default function App() {
  return (
    <TonConnectUIProvider manifestUrl="https://ais-dev-6xbzntq3te5imcqv5o4fuy-525650851.us-west2.run.app/tonconnect-manifest.json">
      <AppContent />
    </TonConnectUIProvider>
  );
}
