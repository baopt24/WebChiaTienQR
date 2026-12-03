import React, { useState, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { socket } from '../services/socket';

export default function ConnectionStatus() {
  const [disconnected, setDisconnected] = useState(false);

  useEffect(() => {
    const handleConnect = () => setDisconnected(false);
    const handleDisconnect = () => setDisconnected(true);
    const handleReconnectAttempt = () => setDisconnected(true);
    const handleConnectError = () => setDisconnected(true);

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.io?.on('reconnect_attempt', handleReconnectAttempt);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.io?.off('reconnect_attempt', handleReconnectAttempt);
    };
  }, []);

  if (!disconnected) return null;

  return (
    <div className="fixed top-0 left-0 right-0 z-[55] bg-amber-500 text-white text-xs font-bold py-1.5 px-4 shadow-md flex items-center justify-center gap-2 animate-slide-down-bar">
      <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
      <span>Mất kết nối máy chủ – đang kết nối lại…</span>
    </div>
  );
}
