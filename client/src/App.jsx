import React, { useState, useEffect, useRef, useCallback } from 'react';
import { socket, SERVER_URL, updateServerTimeOffset } from './services/socket';
import { formatVND } from './utils/formatters';
import { playTingTingSound } from './utils/audio';
import {
  getSessionToken,
  saveActiveSession,
  getActiveSession,
  clearActiveSession
} from './utils/session';

// Modular Components
import JoinCreateModal from './components/JoinCreateModal';
import RoomHeader from './components/RoomHeader';
import MenuSection from './components/MenuSection';
import SharedCart from './components/SharedCart';
import LockOrderModal from './components/LockOrderModal';
import BillSummarySection from './components/BillSummarySection';
import QRShareModal from './components/QRShareModal';
import AdminPortal from './components/AdminPortal';
import LuckyWheelModal from './components/LuckyWheelModal';
import FloatingReactions from './components/FloatingReactions';
import OrderHistoryModal from './components/OrderHistoryModal';
import CountdownBanner from './components/CountdownBanner';
import InRoomChat from './components/InRoomChat';
import BillReceiptModal from './components/BillReceiptModal';
import ToastContainer from './components/ToastContainer';
import ConnectionStatus from './components/ConnectionStatus';

import { Lock, Unlock, Utensils, Loader2 } from 'lucide-react';

export default function App() {
  // Check if URL has ?view=admin or ?admin=true
  const [isAdminView, setIsAdminView] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'admin' || params.get('admin') === 'true' || window.location.pathname === '/admin';
  });

  const [userName, setUserName] = useState(localStorage.getItem('vku_user_name') || '');
  const [room, setRoom] = useState(null);
  const [banks, setBanks] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [restoring, setRestoring] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const admin = params.get('view') === 'admin' || params.get('admin') === 'true' || window.location.pathname === '/admin';
    if (admin) return false;
    const saved = getActiveSession();
    const urlRoom = params.get('room')?.trim().toUpperCase();
    return Boolean(saved && (!urlRoom || urlRoom === saved.roomId));
  });

  // Modals state
  const [showQRModal, setShowQRModal] = useState(false);
  const [showLockModal, setShowLockModal] = useState(false);
  const [showWheelModal, setShowWheelModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [wheelSpinData, setWheelSpinData] = useState(null);

  // Refs to prevent stale closures & join storms
  const roomRef = useRef(null);
  const userNameRef = useRef(userName);
  const activeRoomIdRef = useRef(null);
  const rejoiningRef = useRef(false);
  const wasDisconnectedRef = useRef(false);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    userNameRef.current = userName;
  }, [userName]);

  const dismissToast = useCallback((id) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const triggerToast = useCallback((msg, type = 'success') => {
    if (!msg) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev.slice(-3), { id, msg, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3500);
  }, []);

  // Session restore on initial mount (F5 / page reload)
  useEffect(() => {
    if (isAdminView) return;

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room')?.trim().toUpperCase();
    const saved = getActiveSession();

    if (!saved) {
      setRestoring(false);
      return;
    }

    if (urlRoom && urlRoom !== saved.roomId) {
      clearActiveSession();
      setRestoring(false);
      return;
    }

    rejoiningRef.current = true;
    activeRoomIdRef.current = saved.roomId;
    setUserName(saved.userName);
    userNameRef.current = saved.userName;

    let settled = false;
    const restoreTimeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      rejoiningRef.current = false;
      activeRoomIdRef.current = null;
      setRestoring(false);
      triggerToast('Không thể khôi phục phòng (mất kết nối máy chủ).', 'warning');
    }, 6000);

    socket.emit(
      'join_room',
      {
        roomId: saved.roomId,
        userName: saved.userName,
        sessionToken: getSessionToken()
      },
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(restoreTimeout);
        rejoiningRef.current = false;
        setRestoring(false);

        if (res?.success && res.room) {
          activeRoomIdRef.current = res.room.id;
          roomRef.current = res.room;
          setRoom(res.room);
          saveActiveSession({ roomId: res.room.id, userName: saved.userName });
        } else {
          activeRoomIdRef.current = null;
          clearActiveSession();
          triggerToast('Phòng cũ đã đóng', 'warning');
        }
      }
    );
  }, [isAdminView, triggerToast]);

  // Initial Data Fetching & Socket listeners
  useEffect(() => {
    fetch(`${SERVER_URL}/api/banks`)
      .then(res => res.json())
      .then(data => setBanks(data))
      .catch(err => console.error('Error loading banks:', err));

    const handleRoomState = (updatedRoom) => {
      if (!updatedRoom || !activeRoomIdRef.current) return;
      if (updatedRoom.id !== activeRoomIdRef.current) return;
      setRoom(updatedRoom);
    };

    const handleGlobalCatalogUpdated = (updatedCatalog) => {
      setRoom(prev => {
        if (!prev) return null;
        return { ...prev, restaurants: updatedCatalog };
      });
      triggerToast('Thực đơn các quán vừa được Admin cập nhật thời gian thực!', 'info');
    };

    const handleMemberJoined = ({ userName: joinedUser }) => {
      if (!activeRoomIdRef.current || !joinedUser) return;
      if (joinedUser.toLowerCase() !== (userNameRef.current || '').trim().toLowerCase()) {
        triggerToast(`${joinedUser} vừa tham gia phòng!`, 'info');
      }
    };

    const handleOrderLocked = () => {
      triggerToast('Đơn hàng đã được khóa & phân bổ chi phí VietQR!', 'success');
    };

    const handleOrderUnlocked = () => {
      triggerToast('Chủ phòng đã mở khóa đơn!', 'info');
    };

    const handlePaymentReported = ({ memberName, amount }) => {
      playTingTingSound();
      triggerToast(`🔔 ${memberName} vừa báo đã chuyển ${formatVND(amount)}!`, 'info');
    };

    const handlePaymentConfirmed = ({ memberName, amount }) => {
      playTingTingSound();
      triggerToast(`🎉 Xác nhận: ${memberName} đã thanh toán thành công ${formatVND(amount)}!`, 'success');
    };

    const handlePaymentRejected = ({ memberName, reason }) => {
      triggerToast(`⚠️ Báo chưa nhận được tiền từ ${memberName}: ${reason}`, 'warning');
    };

    const handleWheelSpun = (data) => {
      setWheelSpinData(data);
      setShowWheelModal(true);
    };

    const handleAllPaymentsCompleted = ({ message }) => {
      playTingTingSound();
      triggerToast(`🎉 ${message}`, 'success');
    };

    const handleCountdownUpdated = ({ countdownEnd, durationMinutes, serverNow }) => {
      if (serverNow) updateServerTimeOffset(serverNow);
      setRoom(prev => {
        if (!prev) return null;
        return { ...prev, countdownEnd };
      });
      if (countdownEnd && durationMinutes) {
        triggerToast(`⏳ Host vừa hẹn giờ chốt đơn: ${durationMinutes} phút!`, 'info');
      } else if (!countdownEnd) {
        triggerToast('Host đã hủy hẹn giờ chốt đơn.', 'info');
      }
    };

    const handleActionError = ({ message } = {}) => {
      if (message) triggerToast(message, 'error');
    };

    const handleDisconnect = () => {
      wasDisconnectedRef.current = true;
    };

    const handleConnect = () => {
      if (!wasDisconnectedRef.current) return;
      wasDisconnectedRef.current = false;

      const targetRoomId = activeRoomIdRef.current;
      const targetUser = (userNameRef.current || '').trim();
      if (!targetRoomId || !targetUser || rejoiningRef.current) return;

      rejoiningRef.current = true;
      socket.emit(
        'join_room',
        { roomId: targetRoomId, userName: targetUser, sessionToken: getSessionToken() },
        (res) => {
          rejoiningRef.current = false;
          if (res?.success && res.room) {
            setRoom(res.room);
            triggerToast('Đã kết nối lại', 'success');
          } else {
            activeRoomIdRef.current = null;
            clearActiveSession();
            setRoom(null);
            triggerToast('Phòng không còn tồn tại sau khi mất kết nối.', 'warning');
          }
        }
      );
    };

    socket.on('room_state', handleRoomState);
    socket.on('global_catalog_updated', handleGlobalCatalogUpdated);
    socket.on('member_joined', handleMemberJoined);
    socket.on('order_locked', handleOrderLocked);
    socket.on('order_unlocked', handleOrderUnlocked);
    socket.on('payment_reported', handlePaymentReported);
    socket.on('payment_confirmed', handlePaymentConfirmed);
    socket.on('payment_rejected', handlePaymentRejected);
    socket.on('wheel_spun', handleWheelSpun);
    socket.on('all_payments_completed', handleAllPaymentsCompleted);
    socket.on('countdown_updated', handleCountdownUpdated);
    socket.on('action_error', handleActionError);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect', handleConnect);

    return () => {
      socket.off('room_state', handleRoomState);
      socket.off('global_catalog_updated', handleGlobalCatalogUpdated);
      socket.off('member_joined', handleMemberJoined);
      socket.off('order_locked', handleOrderLocked);
      socket.off('order_unlocked', handleOrderUnlocked);
      socket.off('payment_reported', handlePaymentReported);
      socket.off('payment_confirmed', handlePaymentConfirmed);
      socket.off('payment_rejected', handlePaymentRejected);
      socket.off('wheel_spun', handleWheelSpun);
      socket.off('all_payments_completed', handleAllPaymentsCompleted);
      socket.off('countdown_updated', handleCountdownUpdated);
      socket.off('action_error', handleActionError);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect', handleConnect);
    };
  }, [triggerToast]);

  // -------------------------------------------------------------
  // DEDICATED ADMIN PORTAL (Không cần đăng nhập vào phòng)
  // -------------------------------------------------------------
  if (isAdminView) {
    return (
      <>
        <ConnectionStatus />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <AdminPortal
          onBackToUserApp={() => {
            setIsAdminView(false);
            window.history.pushState({}, '', window.location.pathname);
          }}
        />
      </>
    );
  }

  // -------------------------------------------------------------
  // SESSION RESTORE SPLASH
  // -------------------------------------------------------------
  if (restoring) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-orange-50 via-white to-amber-50 flex flex-col items-center justify-center p-4">
        <ConnectionStatus />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <div className="flex flex-col items-center gap-4 animate-scale-in text-center">
          <div className="w-20 h-20 rounded-3xl bg-gradient-to-tr from-orange-500 to-amber-400 text-white shadow-2xl shadow-orange-500/30 flex items-center justify-center">
            <Utensils className="w-10 h-10" />
          </div>
          <div className="flex items-center gap-2 text-sm font-bold text-slate-700">
            <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
            <span>Đang khôi phục phòng…</span>
          </div>
        </div>
      </div>
    );
  }

  // Actions
  const handleAddItem = (dish, customNote = '') => {
    if (!room || room.isLocked) return;
    socket.emit('add_item', {
      roomId: room.id,
      item: {
        dishName: dish.name,
        price: dish.price,
        note: customNote,
        restaurantName: dish.restaurantName || 'Quán tự chọn',
        userName
      }
    });
    triggerToast(`Đã thêm: ${dish.name} (${dish.restaurantName || ''})`, 'success');
  };

  const handleRemoveItem = (itemId) => {
    if (!room || room.isLocked) return;
    socket.emit('remove_item', {
      roomId: room.id,
      itemId
    });
  };

  const handleConfirmLock = ({ shippingFee, discountAmount }) => {
    if (!room) return;
    socket.emit('lock_order', {
      roomId: room.id,
      shippingFee,
      discountAmount,
      hostAccount: room.hostAccount
    });
    setShowLockModal(false);
  };

  const handleUnlockRoom = () => {
    if (window.confirm('Bạn có chắc muốn mở lại phòng để mọi người tiếp tục thêm/sửa món?')) {
      socket.emit('unlock_order', { roomId: room.id });
    }
  };

  const handleLeaveRoom = () => {
    if (window.confirm('Bạn có chắc chắn muốn rời khỏi phòng gom đơn này?')) {
      const leavingRoomId = room?.id;
      activeRoomIdRef.current = null;
      roomRef.current = null;
      clearActiveSession();
      setShowQRModal(false);
      setShowLockModal(false);
      setShowWheelModal(false);
      setShowReceiptModal(false);
      if (leavingRoomId) {
        socket.emit('leave_room', { roomId: leavingRoomId });
      }
      setRoom(null);
      triggerToast('Bạn đã rời khỏi phòng.', 'info');
    }
  };

  const isHost = room && (
    room.hostSocketId === socket.id ||
    room.hostName.toLowerCase() === (userName || '').trim().toLowerCase()
  );

  const totalItemsCount = room?.items?.length || 0;
  const totalSubtotal = room?.items?.reduce((s, it) => s + (Number(it.price) || 0), 0) || 0;

  // -------------------------------------------------------------
  // VIEW: AUTH / JOIN / CREATE (If not in any room)
  // -------------------------------------------------------------
  if (!room) {
    return (
      <>
        <ConnectionStatus />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />

        <JoinCreateModal
          banks={banks}
          onRoomJoined={(joinedRoom, name) => {
            activeRoomIdRef.current = joinedRoom.id;
            roomRef.current = joinedRoom;
            userNameRef.current = name;
            saveActiveSession({ roomId: joinedRoom.id, userName: name });
            setUserName(name);
            setRoom(joinedRoom);
          }}
          triggerToast={triggerToast}
          onOpenHistory={() => setShowHistoryModal(true)}
          onOpenAdmin={() => setIsAdminView(true)}
        />

        {showHistoryModal && (
          <OrderHistoryModal onClose={() => setShowHistoryModal(false)} />
        )}
      </>
    );
  }

  // -------------------------------------------------------------
  // VIEW: ACTIVE ROOM
  // -------------------------------------------------------------
  return (
    <div className="min-h-screen bg-gradient-to-b from-orange-50/40 to-slate-50">
      <ConnectionStatus />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Room Header */}
      <RoomHeader
        room={room}
        userName={userName}
        onOpenQR={() => setShowQRModal(true)}
        onOpenWheel={() => setShowWheelModal(true)}
        onOpenHistory={() => setShowHistoryModal(true)}
        onLeaveRoom={handleLeaveRoom}
      />

      {/* Main Content Area — 2-col on desktop */}
      <div className="max-w-7xl mx-auto px-4 pb-36 md:pb-28 pt-3 md:pt-5">
        {/* Real-time Order Countdown Timer Banner */}
        <CountdownBanner
          room={room}
          isHost={isHost}
          onTimerEnded={() => {
            if (isHost) {
              triggerToast('⏳ Đã hết giờ chọn món! Hãy bấm "Chốt đơn & Chia tiền".', 'warning');
            } else {
              triggerToast('⏳ Đã hết thời gian chọn món!', 'warning');
            }
          }}
        />

        <div className="md:grid md:grid-cols-[1fr,440px] md:gap-6 lg:grid-cols-[1fr,480px] items-start">

          {/* ── LEFT COLUMN: Menu ── */}
          <div className="order-2 md:order-1 animate-slide-up">
            {/* Multi-Restaurant Menu Section */}
            <MenuSection
              restaurants={room.restaurants || []}
              cartItems={room.items || []}
              isLocked={room.isLocked}
              onAddItem={handleAddItem}
            />
          </div>

          {/* ── RIGHT COLUMN: Cart + Bill Summary (Sticky & Independent Scroll on Desktop) ── */}
          <div className="order-1 md:order-2 space-y-4 mb-4 md:mb-0 animate-fade-in-down md:sticky md:top-20 md:self-start md:max-h-[calc(100vh-6.5rem)] md:overflow-y-auto pr-0.5">
            {/* Live Floating Emoji Reactions Bar */}
            <FloatingReactions
              roomId={room.id}
              currentUserName={userName}
            />

            {/* Bill Summary (only when locked) */}
            {room.isLocked && room.billSummary && (
              <BillSummarySection
                billSummary={room.billSummary}
                currentUserName={userName}
                hostName={room.hostName}
                hostAccount={room.hostAccount}
                roomId={room.id}
                isHost={isHost}
                onUnlockRoom={handleUnlockRoom}
                triggerToast={triggerToast}
                onOpenReceipt={() => setShowReceiptModal(true)}
              />
            )}

            {/* Real-time Shared Cart */}
            <SharedCart
              items={room.items}
              currentUserName={userName}
              isHost={isHost}
              isLocked={room.isLocked}
              onRemoveItem={handleRemoveItem}
              triggerToast={triggerToast}
            />
          </div>
        </div>
      </div>

      {/* Sticky Bottom Action Bar */}
      <footer className="fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-md border-t border-slate-200 z-30 shadow-xl">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div>
            <span className="text-[11px] text-slate-400 block font-medium">
              Tổng giỏ ({totalItemsCount} món)
            </span>
            <span key={totalSubtotal} className="text-xl font-black text-orange-600 animate-bump inline-block">
              {formatVND(totalSubtotal)}
            </span>
          </div>

          {isHost ? (
            !room.isLocked ? (
              <button
                onClick={() => setShowLockModal(true)}
                disabled={totalItemsCount === 0}
                className={`px-6 py-3 rounded-2xl font-bold text-sm text-white shadow-lg transition-all flex items-center gap-2 ${
                  totalItemsCount > 0 
                    ? 'bg-gradient-to-r from-orange-500 to-amber-500 shadow-orange-500/30 hover:opacity-95 active:scale-[0.98]' 
                    : 'bg-slate-300 cursor-not-allowed shadow-none'
                }`}
              >
                <Lock className="w-4 h-4" />
                <span>Chốt đơn &amp; Chia tiền</span>
              </button>
            ) : (
              <button
                onClick={handleUnlockRoom}
                className="px-6 py-3 rounded-2xl font-bold text-sm bg-slate-100 hover:bg-slate-200 text-slate-700 transition-all flex items-center gap-2 active:scale-[0.98]"
              >
                <Unlock className="w-4 h-4" />
                <span>Mở lại phòng</span>
              </button>
            )
          ) : (
            <span className={`text-xs font-semibold px-4 py-2.5 rounded-2xl ${
              room.isLocked 
                ? 'text-amber-700 bg-amber-50 border border-amber-200' 
                : 'text-slate-500 bg-slate-100'
            }`}>
              {room.isLocked ? '🔒 Đã khóa đơn (Xem VietQR phía trên)' : '⏳ Đang đợi chủ phòng chốt'}
            </span>
          )}
        </div>
      </footer>

      {/* Modals */}
      {showQRModal && (
        <QRShareModal
          roomId={room.id}
          onClose={() => setShowQRModal(false)}
          triggerToast={triggerToast}
        />
      )}

      {showLockModal && (
        <LockOrderModal
          totalSubtotal={totalSubtotal}
          onClose={() => setShowLockModal(false)}
          onConfirmLock={handleConfirmLock}
        />
      )}

      {showWheelModal && (
        <LuckyWheelModal
          room={room}
          currentUserName={userName}
          externalSpinData={wheelSpinData}
          onClose={() => setShowWheelModal(false)}
          triggerToast={triggerToast}
        />
      )}

      {showHistoryModal && (
        <OrderHistoryModal
          onClose={() => setShowHistoryModal(false)}
        />
      )}

      {showReceiptModal && room?.billSummary && (
        <BillReceiptModal
          room={room}
          billSummary={room.billSummary}
          onClose={() => setShowReceiptModal(false)}
          triggerToast={triggerToast}
        />
      )}

      {/* Real-time In-Room Floating Chat Box with Quick Chips */}
      <InRoomChat
        roomId={room.id}
        currentUserName={userName}
        isHost={isHost}
        initialMessages={room.messages || []}
      />
    </div>
  );
}
