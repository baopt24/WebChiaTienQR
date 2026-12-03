import { calculateFairSplitBill } from './billSplit.js';
import { PRESET_RESTAURANTS } from './data/presets.js';
import { cleanIp, saveCompletedRoomHistory } from './data/orderHistory.js';

// In-Memory Room Store
export const rooms = new Map();

// Helper: Extract and normalize client IP from socket handshake
export function getSocketIp(socket) {
  const trustProxy = process.env.TRUST_PROXY === 'true';
  const forwarded = trustProxy ? socket.handshake?.headers?.['x-forwarded-for'] : null;
  const raw = forwarded ? forwarded.split(',')[0].trim() : socket.handshake?.address;
  return cleanIp(raw);
}

// Helper: Safe wrapper so malformed/missing payloads never crash the socket server
function safe(handler) {
  return (...args) => {
    try {
      return handler(...args);
    } catch (err) {
      console.error('[Socket Handler Error]', err);
      const maybeCb = args[args.length - 1];
      if (typeof maybeCb === 'function') {
        try {
          maybeCb({ success: false, message: 'Lỗi xử lý yêu cầu trên máy chủ!' });
        } catch {
          // ignore callback errors
        }
      }
    }
  };
}

// Helper: Normalize arbitrary incoming payload to an object
function asObj(payload) {
  return payload && typeof payload === 'object' ? payload : {};
}

// Helper: Lookup current socket's member record inside a room
function getMember(room, socket) {
  if (!room || !Array.isArray(room.members)) return null;
  return room.members.find(m => m.id === socket.id) || null;
}

// Helper: Authoritative Host check
function isHostSocket(room, socket) {
  if (!room) return false;
  return socket.id === room.hostSocketId || Boolean(getMember(room, socket)?.isHost);
}

// Helper: Strip sensitive fields (sessionToken, clientIp, hostIp) before broadcasting
export function publicRoom(room) {
  if (!room) return null;
  const { hostIp, ...rest } = room;
  return {
    ...rest,
    members: (room.members || []).map(({ sessionToken, clientIp, ...m }) => m),
    items: (room.items || []).map(({ clientIp, ...it }) => it)
  };
}

// Helper: Send standardized error event to requesting client
function rejectAction(socket, message) {
  socket.emit('action_error', { message });
}

// Generate readable 4-digit Room ID e.g. "ROOM-8888"
export function generateUniqueRoomId() {
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  let id = `ROOM-${randomSuffix}`;
  let attempts = 0;
  while (rooms.has(id) && attempts < 50) {
    id = `ROOM-${Math.floor(1000 + Math.random() * 9000)}`;
    attempts++;
  }
  return id;
}

// Deep clone presets so each room has its own isolated menu state
function getClonedPresets() {
  return JSON.parse(JSON.stringify(PRESET_RESTAURANTS));
}

export function registerSocketHandlers(io) {
  // Periodic cleanup for abandoned rooms older than 24 hours
  const CLEANUP_INTERVAL_MS = 30 * 60 * 1000;
  const MAX_ROOM_AGE_MS = 24 * 60 * 60 * 1000;
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, room] of rooms.entries()) {
      const ageMs = now - new Date(room.createdAt).getTime();
      const activeSocketsCount = io.sockets.adapter.rooms.get(id)?.size || 0;
      if (ageMs > MAX_ROOM_AGE_MS && activeSocketsCount === 0) {
        rooms.delete(id);
        console.log(`[Room Cleanup] Removed stale empty room ${id}`);
      }
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();

  io.on('connection', (socket) => {
    console.log(`[Socket Connected] Socket ID: ${socket.id}`);
    socket.emit('server_time', { now: Date.now() });

    /**
     * Phase 1: Room Creation (Host Role)
     * Event: create_room
     */
    socket.on('create_room', safe((rawPayload = {}, callback) => {
      const { hostName, roomTitle, hostAccount, sessionToken } = asObj(rawPayload);
      const cleanHost = (typeof hostName === 'string' ? hostName : '').trim() || 'Chủ phòng';
      const roomId = generateUniqueRoomId();
      const clientIp = getSocketIp(socket);

      const newRoom = {
        id: roomId,
        uid: `${roomId}-${Date.now()}`,
        title: (typeof roomTitle === 'string' ? roomTitle : '').trim() || `Phiên gom đơn của ${cleanHost}`,
        hostName: cleanHost,
        hostSocketId: socket.id,
        hostIp: clientIp,
        restaurants: getClonedPresets(),
        members: [
          {
            id: socket.id,
            name: cleanHost,
            isHost: true,
            joinedAt: new Date(),
            clientIp,
            sessionToken: typeof sessionToken === 'string' ? sessionToken : null
          }
        ],
        items: [],
        isLocked: false,
        hostAccount: {
          bankId: hostAccount?.bankId || 'MB',
          accountNo: hostAccount?.accountNo || '0987654321',
          accountName: hostAccount?.accountName || cleanHost
        },
        feeSettings: {
          shippingFee: 0,
          discountAmount: 0
        },
        countdownEnd: null,
        messages: [],
        billSummary: null,
        historySaved: false,
        createdAt: new Date()
      };

      rooms.set(roomId, newRoom);
      socket.join(roomId);

      console.log(`[Room Created] ${roomId} by Host: ${cleanHost} (IP: ${clientIp})`);

      if (typeof callback === 'function') {
        callback({ success: true, room: publicRoom(newRoom) });
      }
    }));

    /**
     * Phase 1: Room Joining (Member Role & Session Reclaim)
     * Event: join_room
     */
    socket.on('join_room', safe((rawPayload = {}, callback) => {
      const { roomId, userName, sessionToken } = asObj(rawPayload);
      const normalizedId = (typeof roomId === 'string' ? roomId : '').trim().toUpperCase();
      const cleanName = (typeof userName === 'string' ? userName : '').trim();
      const cleanToken = typeof sessionToken === 'string' && sessionToken ? sessionToken : null;
      const clientIp = getSocketIp(socket);

      if (!cleanName) {
        if (typeof callback === 'function') callback({ success: false, message: 'Vui lòng nhập tên của bạn!' });
        return;
      }

      const room = rooms.get(normalizedId);
      if (!room) {
        if (typeof callback === 'function') callback({ success: false, message: 'Phòng không tồn tại hoặc đã đóng!' });
        return;
      }

      const existingMember = room.members.find(
        m => m.name.toLowerCase() === cleanName.toLowerCase()
      );

      if (existingMember) {
        const sameToken = Boolean(cleanToken && existingMember.sessionToken && existingMember.sessionToken === cleanToken);
        const existingSocketActive = Boolean(existingMember.id && io.sockets.sockets.get(existingMember.id));
        const sameSocket = existingMember.id === socket.id;

        if (!sameToken && existingSocketActive && !sameSocket) {
          if (typeof callback === 'function') {
            callback({
              success: false,
              message: 'Tên này đang được người khác sử dụng trong phòng. Vui lòng chọn tên khác!'
            });
          }
          return;
        }

        existingMember.id = socket.id;
        existingMember.clientIp = clientIp;
        if (cleanToken) existingMember.sessionToken = cleanToken;
        if (existingMember.isHost) {
          room.hostSocketId = socket.id;
          room.hostIp = clientIp;
        }
      } else {
        room.members.push({
          id: socket.id,
          name: cleanName,
          isHost: false,
          joinedAt: new Date(),
          clientIp,
          sessionToken: cleanToken
        });
      }

      socket.join(room.id);

      const safeRoom = publicRoom(room);
      console.log(`[Member Joined] ${cleanName} joined ${room.id} (IP: ${clientIp}, Total: ${room.members.length})`);

      io.to(room.id).emit('room_state', safeRoom);
      io.to(room.id).emit('member_joined', {
        userName: existingMember ? existingMember.name : cleanName,
        members: safeRoom.members
      });

      if (typeof callback === 'function') {
        callback({ success: true, room: safeRoom });
      }
    }));

    /**
     * Phase 1: Leave Room cleanly
     * Event: leave_room
     */
    socket.on('leave_room', safe((rawPayload = {}) => {
      const { roomId } = asObj(rawPayload);
      const normalizedId = (typeof roomId === 'string' ? roomId : '').trim().toUpperCase();
      if (normalizedId) socket.leave(normalizedId);
      if (roomId && roomId !== normalizedId) socket.leave(roomId);

      const room = rooms.get(roomId) || rooms.get(normalizedId);
      if (!room) return;

      const member = getMember(room, socket);
      if (member && !member.isHost) {
        const hasOrderedItems = room.items.some(
          it => it.userName.toLowerCase() === member.name.toLowerCase()
        );
        if (!hasOrderedItems) {
          room.members = room.members.filter(m => m.id !== socket.id);
        }
      }

      io.to(room.id).emit('room_state', publicRoom(room));
    }));

    /**
     * Phase 2: Add item to shared cart
     * Event: add_item
     */
    socket.on('add_item', safe((rawPayload = {}) => {
      const { roomId, item } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;
      if (room.isLocked) {
        return rejectAction(socket, 'Đơn hàng đã khóa, không thể thêm món!');
      }

      const member = getMember(room, socket);
      if (!member) {
        return rejectAction(socket, 'Bạn chưa ở trong phòng');
      }

      if (!item || typeof item !== 'object' || typeof item.dishName !== 'string' || !item.dishName.trim()) {
        return rejectAction(socket, 'Thông tin món ăn không hợp lệ!');
      }

      const newItem = {
        id: `${socket.id}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        dishName: item.dishName.trim(),
        price: Math.max(0, Number(item.price) || 0),
        note: (typeof item.note === 'string' ? item.note : '').trim().substring(0, 200),
        restaurantName: (typeof item.restaurantName === 'string' && item.restaurantName.trim()) || 'Quán tự chọn',
        userName: member.name, // Authoritative name from verified room member
        userSocketId: socket.id,
        clientIp: getSocketIp(socket),
        createdAt: new Date()
      };

      room.items.push(newItem);

      console.log(`[Cart Added] ${newItem.dishName} (${newItem.restaurantName}) by ${newItem.userName} in ${roomId}`);

      const safeRoom = publicRoom(room);
      io.to(roomId).emit('cart_updated', { items: safeRoom.items });
      io.to(roomId).emit('room_state', safeRoom);
    }));

    /**
     * Phase 2: Remove item from shared cart (Owner or Host only)
     * Event: remove_item
     */
    socket.on('remove_item', safe((rawPayload = {}) => {
      const { roomId, itemId } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;
      if (room.isLocked) {
        return rejectAction(socket, 'Đơn hàng đã khóa, không thể xóa món!');
      }

      const itemToRemove = room.items.find(i => i.id === itemId);
      if (!itemToRemove) return;

      const member = getMember(room, socket);
      const isHost = isHostSocket(room, socket);
      if (!isHost && (!member || itemToRemove.userName.toLowerCase() !== member.name.toLowerCase())) {
        return rejectAction(socket, 'Bạn chỉ có thể xóa món của chính mình!');
      }

      room.items = room.items.filter(i => i.id !== itemId);

      console.log(`[Cart Removed] ${itemToRemove.dishName} from ${roomId}`);

      const safeRoom = publicRoom(room);
      io.to(roomId).emit('cart_updated', { items: safeRoom.items });
      io.to(roomId).emit('room_state', safeRoom);
    }));

    /**
     * Phase 2: Add custom dish or new restaurant inside room
     * Event: add_custom_dish
     */
    socket.on('add_custom_dish', safe((rawPayload = {}) => {
      const { roomId, dish } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;
      if (room.isLocked) {
        return rejectAction(socket, 'Đơn hàng đã khóa, không thể thêm món mới!');
      }

      const member = getMember(room, socket);
      if (!member) {
        return rejectAction(socket, 'Bạn chưa ở trong phòng');
      }

      if (!dish || typeof dish !== 'object' || typeof dish.name !== 'string' || !dish.name.trim()) {
        return rejectAction(socket, 'Tên món ăn không hợp lệ!');
      }

      const targetRestName = (typeof dish.restaurantName === 'string' ? dish.restaurantName : '').trim() || 'Quán khác / Tự do';

      let targetRest = room.restaurants.find(
        r => r.name.toLowerCase() === targetRestName.toLowerCase()
      );

      if (!targetRest) {
        targetRest = {
          id: `custom-rest-${Date.now()}`,
          name: targetRestName,
          category: 'Quán tự thêm',
          image: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=400&q=80',
          items: []
        };
        room.restaurants.push(targetRest);
      }

      const newDish = {
        id: `custom-${Date.now()}`,
        name: dish.name.trim(),
        price: Math.max(0, Number(dish.price) || 0),
        category: (typeof dish.category === 'string' && dish.category.trim()) || 'Món thêm',
        desc: (typeof dish.desc === 'string' && dish.desc.trim()) || 'Món do thành viên thêm',
        image: dish.image || 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=300&q=80',
        restaurantName: targetRest.name
      };

      targetRest.items.push(newDish);
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Phase 3 & 4: Host Lock Order & Automated Fair Bill-Splitting
     * Event: lock_order
     */
    socket.on('lock_order', safe((rawPayload = {}) => {
      const { roomId, shippingFee, discountAmount, hostAccount } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;

      if (!isHostSocket(room, socket)) {
        console.warn(`[Unauthorized] Non-host socket ${socket.id} attempted to lock room ${roomId}`);
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền chốt đơn!');
      }

      if (!room.items || room.items.length === 0) {
        return rejectAction(socket, 'Giỏ hàng đang trống, chưa thể chốt đơn!');
      }

      room.isLocked = true;
      room.countdownEnd = null;
      room.feeSettings = {
        shippingFee: Math.max(0, Number(shippingFee) || 0),
        discountAmount: Math.max(0, Number(discountAmount) || 0)
      };

      if (hostAccount && typeof hostAccount === 'object') {
        room.hostAccount = { ...room.hostAccount, ...hostAccount };
      }

      const calculatedBill = calculateFairSplitBill({
        roomId: room.id,
        items: room.items,
        members: room.members,
        shippingFee: room.feeSettings.shippingFee,
        discountAmount: room.feeSettings.discountAmount,
        hostAccount: room.hostAccount
      });

      room.billSummary = calculatedBill;

      console.log(`[Order Locked] ${roomId} - Total Final: ${calculatedBill.grandTotal}đ`);

      io.to(roomId).emit('order_locked', { billSummary: calculatedBill });
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Unlock order to allow edits if needed (Host only, blocked once history saved)
     * Event: unlock_order
     */
    socket.on('unlock_order', safe((rawPayload = {}) => {
      const { roomId } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;

      if (!isHostSocket(room, socket)) {
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền mở lại đơn!');
      }

      if (room.historySaved) {
        return rejectAction(socket, 'Cả phòng đã thanh toán đủ, không thể mở lại đơn.');
      }

      room.isLocked = false;
      room.billSummary = null;

      console.log(`[Order Unlocked] ${roomId}`);
      io.to(roomId).emit('order_unlocked');
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    // ===============================================================
    // PAYMENT CONFIRMATION LIFECYCLE (P2P PEER CONFIRMATION)
    // ===============================================================

    /**
     * Step 1: Member reports that they paid via VietQR
     * Event: report_paid
     */
    socket.on('report_paid', safe((rawPayload = {}) => {
      const { roomId, memberName, proofNote } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room || !room.billSummary) return;

      const member = getMember(room, socket);
      const reqName = (typeof memberName === 'string' ? memberName : '').trim().toLowerCase();
      if (!member || member.name.toLowerCase() !== reqName) {
        return rejectAction(socket, 'Bạn chỉ có thể báo thanh toán cho phần của chính mình!');
      }

      const targetMemberBill = room.billSummary.memberBills?.find(
        m => m.userName.toLowerCase() === member.name.toLowerCase()
      );

      if (!targetMemberBill || targetMemberBill.paymentStatus === 'PAID') return;

      targetMemberBill.paymentStatus = 'PENDING';
      targetMemberBill.proofNote = (typeof proofNote === 'string' ? proofNote : '').trim().substring(0, 200);
      targetMemberBill.reportedAt = new Date();

      console.log(`[Payment Reported] ${member.name} reported paid ${targetMemberBill.finalAmount}đ in ${roomId}`);

      io.to(roomId).emit('payment_reported', {
        memberName: targetMemberBill.userName,
        amount: targetMemberBill.finalAmount
      });
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Step 2: Host confirms that payment was received
     * Event: confirm_payment
     */
    socket.on('confirm_payment', safe((rawPayload = {}) => {
      const { roomId, memberName } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room || !room.billSummary) return;

      if (!isHostSocket(room, socket)) {
        console.warn(`[Unauthorized] Non-host attempted to confirm payment in ${roomId}`);
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền xác nhận thanh toán!');
      }

      const targetMemberBill = room.billSummary.memberBills?.find(
        m => m.userName.toLowerCase() === (typeof memberName === 'string' ? memberName : '').trim().toLowerCase()
      );

      if (!targetMemberBill || targetMemberBill.paymentStatus === 'PAID') return;

      targetMemberBill.paymentStatus = 'PAID';
      targetMemberBill.paidAt = new Date();

      console.log(`[Payment Confirmed] Host verified payment of ${targetMemberBill.userName} (${targetMemberBill.finalAmount}đ) in ${roomId}`);

      io.to(roomId).emit('payment_confirmed', {
        memberName: targetMemberBill.userName,
        amount: targetMemberBill.finalAmount
      });

      // Check if ALL members have now completed payment (the last member just paid!)
      const memberBills = room.billSummary.memberBills || [];
      const allMembersPaid = memberBills.length > 0 && memberBills.every(m => m.paymentStatus === 'PAID');

      if (allMembersPaid && !room.historySaved) {
        room.historySaved = true;
        const savedRecords = saveCompletedRoomHistory(room);
        console.log(`[🎉 ALL PAYMENTS COMPLETED] Room ${roomId} fully collected! Saved ${savedRecords.length} records by Client IP.`);

        io.to(roomId).emit('all_payments_completed', {
          roomId: room.id,
          roomTitle: room.title,
          grandTotal: room.billSummary.grandTotal,
          savedCount: savedRecords.length,
          completedAt: new Date(),
          message: 'Tất cả thành viên đã hoàn tất chuyển tiền! Đơn hàng đã được tự động lưu trữ vào Lịch sử mua hàng theo IP thiết bị.'
        });
      }

      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Step 3: Host marks as unpaid if money not received
     * Event: reject_payment
     */
    socket.on('reject_payment', safe((rawPayload = {}) => {
      const { roomId, memberName, reason } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room || !room.billSummary) return;

      if (!isHostSocket(room, socket)) {
        console.warn(`[Unauthorized] Non-host attempted to reject payment in ${roomId}`);
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền từ chối thanh toán!');
      }

      const targetMemberBill = room.billSummary.memberBills?.find(
        m => m.userName.toLowerCase() === (typeof memberName === 'string' ? memberName : '').trim().toLowerCase()
      );

      if (!targetMemberBill) return;

      targetMemberBill.paymentStatus = 'UNPAID';
      targetMemberBill.proofNote = '';

      console.log(`[Payment Rejected] Host marked ${targetMemberBill.userName} as UNPAID in ${roomId}`);

      io.to(roomId).emit('payment_rejected', {
        memberName: targetMemberBill.userName,
        reason: (typeof reason === 'string' && reason.trim()) || 'Chưa nhận được tiền vào tài khoản'
      });
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    // ===============================================================
    // PHASE 5: REAL-TIME INTERACTIVE FEATURES (REACTIONS & LUCKY WHEEL)
    // ===============================================================

    /**
     * Broadcast floating emoji reaction to all members in the room
     * Event: send_reaction
     */
    socket.on('send_reaction', safe((rawPayload = {}) => {
      const { roomId, emoji, userName } = asObj(rawPayload);
      if (!roomId || !emoji) return;
      const room = rooms.get(roomId);
      const member = getMember(room, socket);
      io.to(roomId).emit('reaction_received', {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        emoji: String(emoji).substring(0, 12),
        userName: member?.name || (typeof userName === 'string' ? userName : '').trim() || 'Thành viên'
      });
    }));

    /**
     * Server-synchronized Lucky Wheel spin ("Ai đi lấy đồ / Ai trả ship?")
     * Event: spin_wheel
     */
    socket.on('spin_wheel', safe((rawPayload = {}) => {
      const { roomId, topic, candidates, spunBy } = asObj(rawPayload);
      if (!roomId || !Array.isArray(candidates) || candidates.length === 0) return;

      const room = rooms.get(roomId);
      const member = getMember(room, socket);
      const winnerIndex = Math.floor(Math.random() * candidates.length);
      const winner = candidates[winnerIndex];
      const extraSpins = 5 + Math.floor(Math.random() * 4); // 5 to 8 full turns

      console.log(`[Lucky Wheel] Room ${roomId} spun by ${member?.name || spunBy} -> Winner: ${winner} (${topic})`);

      io.to(roomId).emit('wheel_spun', {
        topic: (typeof topic === 'string' && topic.trim()) || 'Ai xuống cổng lấy đồ ăn?',
        candidates,
        winnerIndex,
        winner,
        extraSpins,
        spunBy: member?.name || (typeof spunBy === 'string' && spunBy.trim()) || 'Chủ phòng',
        timestamp: Date.now()
      });
    }));

    // ===============================================================
    // PHASE 6: SYNCHRONIZED ORDER COUNTDOWN & IN-ROOM QUICK CHAT
    // ===============================================================

    /**
     * Set synchronized countdown timer for locking orders (Host only)
     * Event: set_countdown
     */
    socket.on('set_countdown', safe((rawPayload = {}) => {
      const { roomId, durationMinutes } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;

      if (!isHostSocket(room, socket)) {
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền hẹn giờ chốt đơn!');
      }

      const mins = Math.max(1, Math.min(120, parseInt(durationMinutes, 10) || 10));
      const now = Date.now();
      room.countdownEnd = now + mins * 60 * 1000;
      console.log(`[Countdown Set] Room ${roomId}: ${mins} mins (ends at ${new Date(room.countdownEnd).toLocaleTimeString()})`);

      io.to(roomId).emit('countdown_updated', {
        roomId,
        countdownEnd: room.countdownEnd,
        durationMinutes: mins,
        serverNow: now
      });
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Clear countdown timer (Host only)
     * Event: clear_countdown
     */
    socket.on('clear_countdown', safe((rawPayload = {}) => {
      const { roomId } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;

      if (!isHostSocket(room, socket)) {
        return rejectAction(socket, 'Chỉ chủ phòng mới có quyền hủy hẹn giờ!');
      }

      room.countdownEnd = null;
      console.log(`[Countdown Cleared] Room ${roomId}`);

      io.to(roomId).emit('countdown_updated', {
        roomId,
        countdownEnd: null,
        serverNow: Date.now()
      });
      io.to(roomId).emit('room_state', publicRoom(room));
    }));

    /**
     * Real-time in-room chat messages
     * Event: send_chat_message
     */
    socket.on('send_chat_message', safe((rawPayload = {}) => {
      const { roomId, text } = asObj(rawPayload);
      const room = rooms.get(roomId);
      if (!room) return;

      const member = getMember(room, socket);
      if (!member) {
        return rejectAction(socket, 'Bạn chưa ở trong phòng');
      }

      const cleanText = (typeof text === 'string' ? text : '').trim();
      if (!cleanText) return;

      const senderName = member.name;
      const isHost = Boolean(member.isHost || senderName.toLowerCase() === (room.hostName || '').toLowerCase());

      const message = {
        id: `MSG-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        roomId,
        userName: senderName,
        text: cleanText.substring(0, 300),
        isHost,
        timestamp: new Date().toISOString()
      };

      if (!room.messages) room.messages = [];
      room.messages.push(message);
      if (room.messages.length > 80) room.messages.shift(); // keep last 80 messages

      console.log(`[Chat] [${roomId}] ${senderName}: ${cleanText}`);
      io.to(roomId).emit('chat_message_received', message);
    }));

    socket.on('disconnect', () => {
      console.log(`[Socket Disconnected] Socket ID: ${socket.id}`);
    });
  });
}
