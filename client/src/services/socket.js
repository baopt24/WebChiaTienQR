import { io } from 'socket.io-client';

// Use VITE_SERVER_URL in cloud production (Netlify + Render), or fall back to LAN IP:4000 locally
export const SERVER_URL =
  import.meta.env.VITE_SERVER_URL ||
  `${window.location.protocol}//${window.location.hostname}:4000`;

export const socket = io(SERVER_URL, {
  autoConnect: true,
  transports: ['websocket', 'polling']
});

let serverTimeOffset = 0;

socket.on('server_time', ({ now }) => {
  if (typeof now === 'number' && !Number.isNaN(now)) {
    serverTimeOffset = now - Date.now();
  }
});

export function updateServerTimeOffset(serverNow) {
  if (typeof serverNow === 'number' && !Number.isNaN(serverNow)) {
    serverTimeOffset = serverNow - Date.now();
  }
}

export function getServerNow() {
  return Date.now() + serverTimeOffset;
}

/**
 * Socket.io Event Contracts Documentation
 * 
 * Client -> Server:
 * - create_room: ({ hostName, roomTitle, hostAccount, sessionToken }, callback)
 * - join_room: ({ roomId, userName, sessionToken }, callback)
 * - leave_room: ({ roomId })
 * - add_item: ({ roomId, item: { dishName, price, note, restaurantName } })
 * - remove_item: ({ roomId, itemId })
 * - add_custom_dish: ({ roomId, dish: { name, price, category, desc } })
 * - lock_order: ({ roomId, shippingFee, discountAmount, hostAccount })
 * - unlock_order: ({ roomId })
 * 
 * Server -> Client:
 * - server_time: ({ now })
 * - room_state: (publicRoomObject)
 * - action_error: ({ message })
 * - member_joined: ({ userName, members })
 * - cart_updated: ({ items })
 * - order_locked: ({ billSummary })
 * - order_unlocked: ()
 */
