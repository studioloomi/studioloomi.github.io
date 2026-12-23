import { decryptMessage, encryptMessage } from "./message-format.js";

const firebaseVersion = "13.5.1";
const firebaseSdkBase = `https://www.gstatic.com/firebasejs/${firebaseVersion}`;
const appShell = document.querySelector("#app-shell");
const list = document.querySelector("#conversation-list");
const search = document.querySelector("#search");
const emptyState = document.querySelector("#empty-state");
const thread = document.querySelector("#message-thread");
const chatName = document.querySelector("#chat-name");
const chatPresence = document.querySelector("#chat-presence");
const headerAvatar = document.querySelector("#header-avatar");
const messageArea = document.querySelector("#message-area");
const composer = document.querySelector("#composer");
const messageInput = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const photoButton = document.querySelector("#photo-button");
const photoInput = document.querySelector("#photo-input");
const connectionNotice = document.querySelector("#connection-notice");
const connectionTitle = document.querySelector("#connection-title");
const connectionCopy = document.querySelector("#connection-copy");

// Filter Pills
const filterAllBtn = document.querySelector("#filter-all");
const filterUnreadBtn = document.querySelector("#filter-unread");
const filterOnlineBtn = document.querySelector("#filter-online");

let authSdk;
let databaseSdk;
let auth;
let database;
let currentUser = null;
let contacts = [];
let messages = [];
let activeContact = null;
let usersUnsubscribe;
let chatUnsubscribe;
let presenceUnsubscribe;
let previewUnsubscribers = new Map();
let latestMessages = new Map();
let authGeneration = 0;
let sending = false;
const chatCache = new Map();
let activeFilter = "all"; // "all" | "unread" | "online"
let authInitPromise = null;
let authInitError = null;

function isHomePage() {
  const path = window.location.pathname.toLowerCase();
  return Boolean(document.querySelector("#app-shell")) ||
    path.endsWith("/home.html") ||
    path.endsWith("/home");
}

function isLoginPage() {
  return !isHomePage();
}

const LOGIN_BUTTON_SELECTOR =
  '#google-login, .google-button, [data-action="google-login"], [name="google login"], [data-framer-name="google login"], .framer-rOoMp, [data-framer-name="Primary"]';

function ensureLoginButtonCursor() {
  if (!isLoginPage() || document.querySelector("#loomi-login-style")) return;
  const style = document.createElement("style");
  style.id = "loomi-login-style";
  style.textContent = `
    ${LOGIN_BUTTON_SELECTOR} {
      cursor: pointer !important;
    }
    #loomi-auth-feedback {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      z-index: 2147483647;
      max-width: min(520px, calc(100vw - 32px));
      padding: 12px 16px;
      border-radius: 12px;
      background: #14191f;
      color: #f3f6f8;
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      font: 500 14px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }
    #loomi-auth-feedback.is-error {
      background: #2b1416;
      border-color: rgba(255, 107, 107, 0.45);
      color: #ffd7d7;
    }
    #loomi-auth-feedback strong {
      display: block;
      margin-bottom: 2px;
      font-weight: 700;
    }
    #loomi-auth-feedback button {
      margin-left: auto;
      background: transparent;
      border: 0;
      color: inherit;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 0 2px;
      opacity: 0.75;
    }
    #loomi-auth-feedback button:hover {
      opacity: 1;
    }
  `;
  document.head.append(style);
}

function showAuthFeedback(title, message, isError = false) {
  if (connectionNotice && connectionTitle && connectionCopy) {
    setConnectionStatus(title, message, isError);
    return;
  }

  let banner = document.querySelector("#loomi-auth-feedback");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "loomi-auth-feedback";
    banner.setAttribute("role", "alert");
    banner.setAttribute("aria-live", "polite");

    const textWrap = document.createElement("div");
    const strong = document.createElement("strong");
    const span = document.createElement("span");
    textWrap.append(strong, span);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss message");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => banner.remove());

    banner.append(textWrap, closeBtn);
    document.body.append(banner);
  }

  banner.classList.toggle("is-error", isError);
  const strong = banner.querySelector("strong");
  const span = banner.querySelector("span");
  if (strong) strong.textContent = title;
  if (span) span.textContent = message;
}

// Performance Memoization Cache for Decrypted Messages
const decryptedCache = new Map();
function getDecryptedMessage(rawPayload) {
  if (!rawPayload) return "";
  let cached = decryptedCache.get(rawPayload);
  if (!cached) {
    cached = decryptMessage(rawPayload);
    if (decryptedCache.size > 1000) decryptedCache.clear();
    decryptedCache.set(rawPayload, cached);
  }
  return cached;
}

function setConnectionStatus(title, message, isError = false) {
  if (connectionTitle && connectionCopy && connectionNotice) {
    connectionTitle.textContent = title;
    connectionCopy.textContent = message;
    connectionNotice.classList.toggle("is-error", isError);
  }
}

function readableError(error) {
  switch (error?.code) {
    case "auth/unauthorized-domain":
      return `Google sign-in is blocked for ${window.location.hostname}. Add "${window.location.hostname}" in Firebase Console → Authentication → Settings → Authorized domains.`;
    case "auth/operation-not-allowed":
      return "Google sign-in is not enabled in Firebase Authentication → Sign-in method.";
    case "auth/popup-blocked":
      return "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.";
    case "auth/popup-closed-by-user":
      return "Sign-in window was closed before completing login. Click Google Login to try again.";
    case "auth/cancelled-popup-request":
      return "Another sign-in popup was opened. Complete that window or try again.";
    case "auth/network-request-failed":
      return "Network error while contacting Google/Firebase. Check your internet connection and try again.";
    case "auth/internal-error":
      return "Firebase Authentication returned an internal error. Check Authorized domains and Google sign-in settings in Firebase Console.";
    case "database/permission-denied":
      return "Firebase denied access. Check the Realtime Database rules for this signed-in account.";
    default:
      return error?.message || "The request failed. Check your connection and try again.";
  }
}

async function loadFirebaseConfig() {
  const configUrls = [
    new URL("./google-services.json", import.meta.url),
    new URL("../app/google-services.json", import.meta.url),
  ];
  let lastError;

  for (const url of configUrls) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        lastError = new Error(`Firebase client settings returned HTTP ${response.status}.`);
        continue;
      }

      const source = await response.json();
      const project = source.project_info;
      const client = source.client?.find(
        (entry) => entry.client_info?.android_client_info?.package_name === "com.echo.loomi",
      ) ?? source.client?.[0];
      const apiKey = client?.api_key?.[0]?.current_key;
      const projectId = project?.project_id;

      if (!apiKey || !projectId || !project.project_number) {
        throw new Error("The Loomi Firebase client settings are incomplete.");
      }

      return {
        apiKey,
        authDomain: `${projectId}.firebaseapp.com`,
        databaseURL: `https://${projectId}-default-rtdb.firebaseio.com`,
        projectId,
        storageBucket: project.storage_bucket,
        messagingSenderId: String(project.project_number),
      };
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    "Could not load Firebase settings. Open the deployed app from GitHub Pages or serve the repository root locally.",
    { cause: lastError },
  );
}

function initials(name) {
  return String(name || "Loomi")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
}

function colorFor(uid) {
  const colors = ["avatar-rose", "avatar-blue", "avatar-gold", "avatar-lilac", "avatar-mint"];
  let hash = 0;
  for (const character of uid) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

function safeImageSource(value) {
  if (typeof value !== "string") return null;
  if (/^https:\/\//i.test(value)) return value.includes("googleusercontent.com") ? value.replace(/=s\d+-c$/, "=s256-c") : value;
  if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(value)) return value;
  if (/^\/9j\/[A-Za-z0-9+\/=\s]+$/.test(value)) return `data:image/jpeg;base64,${value.replace(/\s/g, "")}`;
  return null;
}

function createAvatar(name, uid, imageName, className = "") {
  const avatar = document.createElement("div");
  avatar.className = `avatar ${colorFor(uid)} ${className}`.trim();
  avatar.setAttribute("aria-hidden", "true");

  const imageSource = safeImageSource(imageName);
  if (imageSource) {
    const image = document.createElement("img");
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.src = imageSource;
    image.loading = "lazy";
    image.addEventListener("error", () => image.remove(), { once: true });
    avatar.append(image);
  } else {
    avatar.textContent = initials(name);
  }
  return avatar;
}

function isOnline(user) {
  const lastSeen = Number(user.lastSeen) || 0;
  return String(user.status).toLowerCase() === "online" && Date.now() - lastSeen < 60_000;
}

function formatRelativeTime(timestamp) {
  const value = Number(timestamp);
  if (!value) return "";
  const difference = Math.max(0, Date.now() - value);
  const minutes = Math.floor(difference / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function lastSeenText(user) {
  const ago = formatRelativeTime(user.lastSeen);
  if (!ago) return "offline";
  return ago === "now" ? "last seen just now" : `last seen ${ago} ago`;
}

// Unread is tracked on this device: newest incoming message vs. last one opened here.
function readSeen() {
  try { return JSON.parse(localStorage.getItem(`loomi-seen-${currentUser?.uid}`)) || {}; } catch { return {}; }
}
function chatVisible() {
  return !window.matchMedia("(max-width: 760px)").matches || appShell.classList.contains("chat-open");
}
function markSeen(uid) {
  if (!chatVisible()) return;
  const time = Number(latestMessages.get(uid)?.timestamp);
  if (!time) return;
  try { localStorage.setItem(`loomi-seen-${currentUser.uid}`, JSON.stringify({ ...readSeen(), [uid]: time })); } catch {}
}
function isUnread(user) {
  const latest = latestMessages.get(user.uid);
  if (!latest || latest.senderId === currentUser?.uid || (user.uid === activeContact?.uid && chatVisible())) return false;
  return Number(latest.timestamp) > (readSeen()[user.uid] || 0);
}

function conversationPreview(user) {
  const latest = latestMessages.get(user.uid);
  if (!latest) return isOnline(user) ? "Online" : "Offline";
  const text = getDecryptedMessage(latest.message);
  const isMine = latest.senderId === currentUser?.uid;
  const prefix = isMine ? "You: " : "";
  if (text.startsWith("img:")) return `${prefix}📷 Photo`;
  return `${prefix}${text}`;
}

function renderProfile(user) {
  const name = user.displayName || user.email || "Loomi user";
  const avatar = document.querySelector("#current-avatar");
  if (!avatar) return;
  const imageSource = safeImageSource(user.photoURL);
  avatar.replaceChildren();
  if (imageSource) {
    const image = document.createElement("img");
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.src = imageSource;
    image.addEventListener("error", () => {
      avatar.textContent = initials(name);
    }, { once: true });
    avatar.append(image);
  } else {
    avatar.textContent = initials(name);
  }
  const nameEl = document.querySelector("#current-name");
  const emailEl = document.querySelector("#current-email");
  if (nameEl) nameEl.textContent = name;
  if (emailEl) emailEl.textContent = user.email || "Google account";
}

function updateHeaderAvatar(user) {
  if (!headerAvatar) return;
  const updated = createAvatar(user.name, user.uid, user.imageName, "header-avatar");
  headerAvatar.className = updated.className;
  headerAvatar.replaceChildren(...updated.childNodes);
}

function renderConversations() {
  if (!list) return;
  const query = search ? search.value.trim().toLocaleLowerCase() : "";
  const visibleContacts = contacts
    .filter((user) => {
      const nameMatches = user.name.toLocaleLowerCase().includes(query);
      if (activeFilter === "unread") return nameMatches && isUnread(user);
      if (activeFilter === "online") return nameMatches && isOnline(user);
      return nameMatches;
    })
    .sort((left, right) => {
      const onlineDifference = Number(isOnline(right)) - Number(isOnline(left));
      const leftTime = Number(latestMessages.get(left.uid)?.timestamp) || 0;
      const rightTime = Number(latestMessages.get(right.uid)?.timestamp) || 0;
      return rightTime - leftTime || onlineDifference;
    });

  const onlineEl = document.querySelector("#online-count");
  if (onlineEl) onlineEl.textContent = `${contacts.filter(isOnline).length} online`;

  const fragment = document.createDocumentFragment();

  if (visibleContacts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "conversation-preview";
    empty.textContent = query ? "No contacts match search." : "No Loomi contacts available.";
    empty.style.padding = "16px";
    empty.style.textAlign = "center";
    fragment.append(empty);
    list.replaceChildren(fragment);
    return;
  }

  for (const user of visibleContacts) {
    const button = document.createElement("button");
    button.className = `conversation${user.uid === activeContact?.uid ? " selected" : ""}${isUnread(user) ? " unread" : ""}`;
    button.type = "button";
    button.setAttribute("aria-label", `Open chat with ${user.name}`);
    button.setAttribute("aria-current", user.uid === activeContact?.uid ? "true" : "false");

    const avatarNode = createAvatar(user.name, user.uid, user.imageName);
    if (isOnline(user)) {
      const presenceDot = document.createElement("span");
      presenceDot.className = "presence-dot";
      presenceDot.setAttribute("aria-label", "Online");
      avatarNode.append(presenceDot);
    }
    button.append(avatarNode);

    const copy = document.createElement("div");
    copy.className = "conversation-copy";

    const title = document.createElement("div");
    title.className = "conversation-title";
    const name = document.createElement("strong");
    name.textContent = user.name;
    const time = document.createElement("time");
    time.textContent = formatRelativeTime(latestMessages.get(user.uid)?.timestamp || user.lastSeen);
    title.append(name, time);

    const previewRow = document.createElement("div");
    previewRow.className = "conversation-preview-row";
    const preview = document.createElement("span");
    preview.className = "conversation-preview";
    preview.textContent = conversationPreview(user);
    previewRow.append(preview);

    copy.append(title, previewRow);
    button.append(copy);
    button.addEventListener("click", () => openChat(user.uid));
    fragment.append(button);
  }

  list.replaceChildren(fragment);
  const badge = document.querySelector("#rail-unread-badge");
  if (badge) {
    const count = contacts.filter(isUnread).length;
    badge.textContent = count;
    badge.hidden = !count;
  }
}

function formatDay(timestamp) {
  const date = new Date(Number(timestamp) || Date.now());
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "TODAY";
  if (date.toDateString() === yesterday.toDateString()) return "YESTERDAY";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }).toUpperCase();
}

function formatMessageTime(timestamp) {
  return new Date(Number(timestamp) || Date.now()).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function appendMessageImage(container, payload) {
  const base64 = payload.slice(4).replace(/\s/g, "");
  if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
    container.textContent = "Photo unavailable.";
    return;
  }
  const image = document.createElement("img");
  image.className = "message-photo";
  image.alt = "Shared photo";
  image.loading = "lazy";
  image.src = `data:image/jpeg;base64,${base64}`;
  image.addEventListener("error", () => {
    image.remove();
    container.textContent = "Photo unavailable.";
  }, { once: true });
  container.append(image);
}

function renderMessages() {
  if (!thread || !messageArea) return;
  if (emptyState) emptyState.hidden = true;
  thread.hidden = false;

  const stick = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight < 120
    || messages.at(-1)?.pending;
  const fragment = document.createDocumentFragment();

  if (messages.length === 0) {
    const empty = document.createElement("p");
    empty.className = "conversation-preview";
    empty.textContent = "No messages yet. Send a message to start chatting.";
    empty.style.textAlign = "center";
    empty.style.margin = "auto";
    fragment.append(empty);
    thread.replaceChildren(fragment);
    return;
  }

  let previousDay = "";
  for (const message of messages) {
    const day = formatDay(message.timestamp);
    if (day !== previousDay) {
      const divider = document.createElement("div");
      divider.className = "day-divider";
      const pill = document.createElement("span");
      pill.className = "day-divider-pill";
      pill.textContent = day;
      divider.append(pill);
      fragment.append(divider);
      previousDay = day;
    }

    const isMine = message.senderId === currentUser?.uid;
    const row = document.createElement("div");
    row.className = `message-row${isMine ? " mine" : ""}`;
    if (!isMine && activeContact) {
      row.append(createAvatar(activeContact.name, activeContact.uid, activeContact.imageName, "message-avatar"));
    }

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    const body = getDecryptedMessage(message.message || "");
    if (body.startsWith("img:")) appendMessageImage(bubble, body);
    else bubble.append(document.createTextNode(body));

    const meta = document.createElement("span");
    meta.className = "message-meta";
    meta.textContent = formatMessageTime(message.timestamp);

    if (isMine) {
      const tick = document.createElement("span");
      tick.className = `message-tick ${message.pending ? "" : "sent"}`;
      tick.textContent = message.pending ? "…" : "✓";
      meta.append(tick);
    }

    bubble.append(meta);
    row.append(bubble);
    fragment.append(row);
  }

  thread.replaceChildren(fragment);
  if (stick) messageArea.scrollTop = messageArea.scrollHeight;
}

function chatIdFor(firstUid, secondUid) {
  return firstUid < secondUid ? `${firstUid}_${secondUid}` : `${secondUid}_${firstUid}`;
}

function openChat(uid) {
  const contact = contacts.find((user) => user.uid === uid);
  if (!contact || !currentUser || !database) return;

  activeContact = contact;
  markSeen(uid);
  messages = chatCache.get(uid) || [];
  if (emptyState) emptyState.hidden = true;
  if (thread) thread.hidden = false;
  if (chatName) chatName.textContent = contact.name;
  if (chatPresence) chatPresence.textContent = isOnline(contact) ? "online" : lastSeenText(contact);
  updateHeaderAvatar(contact);
  if (messageInput) {
    messageInput.disabled = false;
    messageInput.placeholder = `Write a message to ${contact.name}`;
  }
  if (photoButton) photoButton.disabled = false;
  if (sendButton) sendButton.disabled = false;
  if (appShell) appShell.classList.add("chat-open");
  renderConversations();
  thread.classList.remove("photos-only");
  document.querySelector("#media-button").setAttribute("aria-pressed", "false");
  renderMessages();
  messageArea.scrollTop = messageArea.scrollHeight;
  if (messageInput) messageInput.focus();

  chatUnsubscribe?.();
  const path = `chats/${chatIdFor(currentUser.uid, contact.uid)}`;

  const chatQuery = databaseSdk.query(
    databaseSdk.ref(database, path),
    databaseSdk.orderByKey(),
    databaseSdk.limitToLast(100)
  );

  chatUnsubscribe = databaseSdk.onValue(
    chatQuery,
    (snapshot) => {
      const value = snapshot.val() || {};
      messages = Object.values(value)
        .filter((message) => message && typeof message.message === "string")
        .sort((left, right) => (Number(left.timestamp) || 0) - (Number(right.timestamp) || 0));
      chatCache.set(uid, messages);
      renderMessages();
      markSeen(uid);
      renderConversations();
    },
    (error) => {
      console.error("Loomi chat listener failed.", error);
      setConnectionStatus("Chat sync unavailable", readableError(error), true);
    },
  );
}

function normalizeContacts(snapshot, uid) {
  const value = snapshot.val() || {};
  return Object.entries(value)
    .filter(([userId, record]) => userId !== uid && record && typeof record === "object")
    .map(([userId, record]) => ({
      uid: userId,
      name: String(record.name || record.email || "Loomi user"),
      email: String(record.email || ""),
      status: String(record.status || "Offline"),
      lastSeen: Number(record.lastSeen) || 0,
      imageName: String(record.imageName || ""),
    }));
}

let heartbeat;

function stopLiveSubscriptions() {
  clearInterval(heartbeat);
  usersUnsubscribe?.();
  chatUnsubscribe?.();
  presenceUnsubscribe?.();
  for (const unsubscribe of previewUnsubscribers.values()) unsubscribe();
  previewUnsubscribers.clear();
  latestMessages.clear();
  usersUnsubscribe = undefined;
  chatUnsubscribe = undefined;
  presenceUnsubscribe = undefined;
}

function subscribeToChatPreviews(uid) {
  const contactIds = new Set(contacts.map((user) => user.uid));
  for (const [contactUid, unsubscribe] of previewUnsubscribers) {
    if (contactIds.has(contactUid)) continue;
    unsubscribe();
    previewUnsubscribers.delete(contactUid);
    latestMessages.delete(contactUid);
  }

  for (const contact of contacts) {
    if (previewUnsubscribers.has(contact.uid)) continue;
    const chatId = chatIdFor(uid, contact.uid);
    const lastMessages = databaseSdk.query(
      databaseSdk.ref(database, `chats/${chatId}`),
      databaseSdk.orderByKey(),
      databaseSdk.limitToLast(2),
    );
    const unsubscribe = databaseSdk.onValue(
      lastMessages,
      (snapshot) => {
        if (currentUser?.uid !== uid) return;
        const latest = Object.values(snapshot.val() || {})
          .filter((message) => message && typeof message.message === "string")
          .sort((left, right) => (Number(left.timestamp) || 0) - (Number(right.timestamp) || 0))
          .at(-1);
        if (latest) latestMessages.set(contact.uid, latest);
        else latestMessages.delete(contact.uid);
        renderConversations();
      },
      (error) => {
        console.error("Loomi conversation preview listener failed.", error);
        setConnectionStatus("Chat previews unavailable", readableError(error), true);
      },
    );
    previewUnsubscribers.set(contact.uid, unsubscribe);
  }
}

function subscribeToContacts(uid) {
  usersUnsubscribe?.();
  usersUnsubscribe = databaseSdk.onValue(
    databaseSdk.ref(database, "users"),
    (snapshot) => {
      contacts = normalizeContacts(snapshot, uid);
      try { localStorage.setItem(`loomi-contacts-${uid}`, JSON.stringify(contacts)); } catch {}
      subscribeToChatPreviews(uid);
      if (activeContact) {
        activeContact = contacts.find((user) => user.uid === activeContact.uid) || activeContact;
        if (chatName) chatName.textContent = activeContact.name;
        if (chatPresence) chatPresence.textContent = isOnline(activeContact) ? "online" : lastSeenText(activeContact);
        updateHeaderAvatar(activeContact);
      }
      renderConversations();
    },
    (error) => {
      console.error("Loomi user listener failed.", error);
      setConnectionStatus("Contacts unavailable", readableError(error), true);
    },
  );
}

function connectPresence(uid) {
  presenceUnsubscribe?.();
  clearInterval(heartbeat);
  heartbeat = setInterval(() => {
    databaseSdk.update(databaseSdk.ref(database, `users/${uid}`), { status: "Online", lastSeen: databaseSdk.serverTimestamp() }).catch(console.error);
    renderConversations();
    if (activeContact && chatPresence) chatPresence.textContent = isOnline(activeContact) ? "online" : lastSeenText(activeContact);
  }, 25_000);
  const connected = databaseSdk.ref(database, ".info/connected");
  presenceUnsubscribe = databaseSdk.onValue(connected, (snapshot) => {
    if (snapshot.val() !== true || currentUser?.uid !== uid) return;

    const statusRef = databaseSdk.ref(database, `users/${uid}/status`);
    const lastSeenRef = databaseSdk.ref(database, `users/${uid}/lastSeen`);
    void (async () => {
      await databaseSdk.onDisconnect(statusRef).set("Offline");
      await databaseSdk.onDisconnect(lastSeenRef).set(databaseSdk.serverTimestamp());
      await databaseSdk.update(databaseSdk.ref(database, `users/${uid}`), {
        status: "Online",
        lastSeen: databaseSdk.serverTimestamp(),
      });
    })().catch((error) => {
      console.error("Loomi presence update failed.", error);
      setConnectionStatus("Presence unavailable", readableError(error), true);
    });
  }, (error) => {
    console.error("Loomi connection listener failed.", error);
    setConnectionStatus("Connection status unavailable", readableError(error), true);
  });
}

async function enterSession(user, generation) {
  currentUser = user;
  contacts = [];
  activeContact = null;
  messages = [];

  if (isLoginPage()) {
    window.location.href = "home.html";
    return;
  }

  if (appShell) appShell.hidden = false;
  renderProfile(user);
  try { contacts = JSON.parse(localStorage.getItem(`loomi-contacts-${user.uid}`)) || []; } catch { contacts = []; }
  renderConversations();
  if (chatName) chatName.textContent = "Select a contact";
  if (chatPresence) chatPresence.textContent = "";
  if (emptyState) emptyState.hidden = false;
  if (thread) thread.hidden = true;
  if (messageInput) {
    messageInput.disabled = true;
    messageInput.placeholder = "Select a contact to start chatting";
  }
  if (sendButton) sendButton.disabled = true;
  if (photoButton) photoButton.disabled = true;
  setConnectionStatus("Connected to Loomi", "Messages sync across your devices.");

  subscribeToContacts(user.uid);

  try {
    const userRef = databaseSdk.ref(database, `users/${user.uid}`);
    const profileSnapshot = await databaseSdk.get(userRef);
    if (generation !== authGeneration) return;
    const profile = profileSnapshot.val() || {};
    renderProfile({ ...user, photoURL: profile.imageName || user.photoURL });
    const updates = {
      uid: user.uid,
      name: user.displayName || user.email || "Loomi user",
      email: user.email || "",
      status: "Online",
      loginType: profile.loginType || "google",
      lastSeen: databaseSdk.serverTimestamp(),
    };
    if (!profile.imageName && user.photoURL) updates.imageName = user.photoURL;
    await databaseSdk.update(userRef, updates);
    if (generation !== authGeneration) return;

    connectPresence(user.uid);
  } catch (error) {
    console.error("Loomi account data could not be loaded.", error);
    setConnectionStatus("Loomi data unavailable", readableError(error), true);
  }
}

function handleAuthState(user) {
  const generation = ++authGeneration;
  stopLiveSubscriptions();
  currentUser = null;
  activeContact = null;
  contacts = [];
  messages = [];

  const onLoginPage = isLoginPage();

  if (!user) {
    // User privacy protection: If not authenticated, always redirect to index.html (login page)
    if (!onLoginPage) {
      window.location.href = "index.html";
      return;
    }
    return;
  }

  // User IS authenticated! If on index.html (login page), redirect to home.html
  if (onLoginPage) {
    window.location.href = "home.html";
    return;
  }

  void enterSession(user, generation);
}

async function sendPayload(payload, clearComposerText = false) {
  if (!currentUser || !activeContact || sending) return;
  if (payload.length > 10_000_000) {
    setConnectionStatus("Message too large", "Choose a smaller photo or send a shorter message.", true);
    return;
  }

  const uid = currentUser.uid;
  const recipientUid = activeContact.uid;
  const chatId = chatIdFor(uid, recipientUid);
  const messageRef = databaseSdk.push(databaseSdk.ref(database, `chats/${chatId}`));
  if (!messageRef.key) {
    setConnectionStatus("Message not sent", "Firebase could not create a message ID. Try again.", true);
    return;
  }

  const timestamp = Date.now();
  const tempMessage = {
    id: messageRef.key,
    senderId: uid,
    receiverId: recipientUid,
    message: payload,
    timestamp,
    pending: true,
  };

  messages.push(tempMessage);
  renderMessages();

  sending = true;
  const composerText = messageInput ? messageInput.value : "";
  if (clearComposerText && messageInput) messageInput.value = "";

  try {
    await databaseSdk.set(messageRef, {
      id: messageRef.key,
      senderId: uid,
      receiverId: recipientUid,
      message: payload,
      timestamp,
      idempotencyKey: messageRef.key,
    });
    tempMessage.pending = false;
    renderMessages();
  } catch (error) {
    console.error("Loomi message could not be sent.", error);
    messages = messages.filter((m) => m.id !== tempMessage.id);
    if (clearComposerText && messageInput && !messageInput.value && activeContact?.uid === recipientUid) messageInput.value = composerText;
    renderMessages();
    setConnectionStatus("Message not sent", readableError(error), true);
  } finally {
    sending = false;
  }
}

function handleSendText(event) {
  event.preventDefault();
  if (!messageInput) return;
  const text = messageInput.value.trim();
  if (!text || text.length > 10_000) return;
  const encrypted = encryptMessage(text);
  void sendPayload(encrypted, true);
}

async function compressPhoto(file) {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose an image smaller than 20 MB.");
  if (typeof createImageBitmap !== "function") throw new Error("This browser cannot resize photos.");

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the photo.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("This browser could not encode the photo."));
    }, "image/jpeg", 0.92);
  });
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("The photo could not be read."));
    reader.readAsDataURL(blob);
  });
  return String(dataUrl).slice(String(dataUrl).indexOf(",") + 1);
}

async function handlePhotoSelection() {
  if (!photoInput) return;
  const file = photoInput.files?.[0];
  photoInput.value = "";
  if (!file) return;
  try {
    setConnectionStatus("Preparing photo", "Resizing the image for Loomi…");
    const base64 = await compressPhoto(file);
    await sendPayload(`img:${base64}`);
  } catch (error) {
    console.error("Loomi photo could not be sent.", error);
    setConnectionStatus("Photo not sent", readableError(error), true);
  }
}

let signInInProgress = false;

async function signIn() {
  if (signInInProgress) return;
  const loginBtns = document.querySelectorAll(LOGIN_BUTTON_SELECTOR);
  const setButtonsBusy = (busy) => {
    loginBtns.forEach((btn) => {
      btn.style.opacity = busy ? "0.7" : "1";
      btn.style.pointerEvents = busy ? "none" : "auto";
    });
  };

  if (!auth || !authSdk) {
    showAuthFeedback("Starting Google sign-in", "Connecting to Firebase Authentication…");
    if (authInitPromise) await authInitPromise;
    if (!auth || !authSdk) {
      showAuthFeedback("Google sign-in unavailable", readableError(authInitError), true);
      return;
    }
  }

  signInInProgress = true;
  setButtonsBusy(true);

  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    const result = await authSdk.signInWithPopup(auth, provider);
    if (result?.user && isLoginPage()) {
      window.location.href = "home.html";
    }
  } catch (error) {
    console.error("Loomi Google sign-in failed.", error);
    const isCancel = error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request";
    showAuthFeedback(
      isCancel ? "Sign-in cancelled" : "Google sign-in failed",
      readableError(error),
      !isCancel,
    );
    setButtonsBusy(false);
    signInInProgress = false;
  }
}

async function signOut() {
  if (!auth || !currentUser) return;
  const uid = currentUser.uid;
  const button = document.querySelector("#sign-out");
  if (button) button.disabled = true;
  try {
    await databaseSdk.update(databaseSdk.ref(database, `users/${uid}`), {
      status: "Offline",
      lastSeen: databaseSdk.serverTimestamp(),
    });
  } catch (error) {
    console.error("Could not update Loomi presence before sign-out.", error);
    setConnectionStatus("Presence update failed", readableError(error), true);
  }
  try {
    await authSdk.signOut(auth);
    chatCache.clear();
    try { localStorage.removeItem(`loomi-contacts-${uid}`); } catch {}
    window.location.href = "index.html";
  } catch (error) {
    console.error("Loomi sign-out failed.", error);
    setConnectionStatus("Sign-out failed", readableError(error), true);
    if (button) button.disabled = false;
  }
}

async function initializeLoomi() {
  try {
    const firebaseConfig = await loadFirebaseConfig();
    const [appModule, authModule, databaseModule] = await Promise.all([
      import(`${firebaseSdkBase}/firebase-app.js`),
      import(`${firebaseSdkBase}/firebase-auth.js`),
      import(`${firebaseSdkBase}/firebase-database.js`),
    ]);
    authSdk = authModule;
    databaseSdk = databaseModule;
    const firebaseApp = appModule.initializeApp(firebaseConfig);
    auth = authSdk.getAuth(firebaseApp);
    database = databaseSdk.getDatabase(firebaseApp);

    // Stay signed in until the user taps Sign out
    try {
      await authSdk.setPersistence(auth, authSdk.browserLocalPersistence);
    } catch (pErr) {
      console.warn("Session persistence note:", pErr);
    }

    authSdk.onAuthStateChanged(auth, handleAuthState, (error) => {
      console.error("Loomi authentication state could not be read.", error);
    });
  } catch (error) {
    authInitError = error;
    console.error("Loomi web authentication could not initialize.", error);
    showAuthFeedback("Google sign-in unavailable", readableError(error), true);
  }
}

// Global Event Listeners
function applyTheme(name) {
  document.body.dataset.theme = name;
  document.body.classList.remove("dark");
  document.body.classList.add("light");
  document.querySelectorAll(".swatch").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pick === name)));
  try {
    localStorage.setItem("loomi-color", name);
    localStorage.setItem("loomi-web-theme", "light");
  } catch {}
}
document.querySelectorAll(".swatch").forEach((b) => b.addEventListener("click", () => applyTheme(b.dataset.pick)));
if (document.querySelector(".swatch")) {
  let saved = "purple", mode = "light";
  try {
    saved = localStorage.getItem("loomi-color") || saved;
    mode = localStorage.getItem("loomi-web-theme") || mode;
  } catch {}
  applyTheme(["purple", "blue", "green", "red", "orange", "teal"].includes(saved) ? saved : "purple");
  if (mode === "dark") try { localStorage.setItem("loomi-web-theme", "dark"); } catch {}
}

// Tap a photo to see it full size
const viewer = document.querySelector("#viewer");
thread?.addEventListener("click", (event) => {
  if (!event.target.matches(".message-photo")) return;
  viewer.querySelector("img").src = event.target.src;
  viewer.showModal();
});
viewer?.addEventListener("click", () => viewer.close());
document.querySelector("#media-button")?.addEventListener("click", (event) => {
  const on = thread.classList.toggle("photos-only");
  event.currentTarget.setAttribute("aria-pressed", String(on));
});
if (search) search.addEventListener("input", renderConversations);
if (composer) composer.addEventListener("submit", handleSendText);

const backBtn = document.querySelector("#back-button");
if (backBtn) backBtn.addEventListener("click", () => appShell?.classList.remove("chat-open"));

// Filter Pills Click Handlers
function setFilter(filterName, activeBtn) {
  activeFilter = filterName;
  [filterAllBtn, filterUnreadBtn, filterOnlineBtn].forEach((btn) => {
    if (btn) {
      btn.classList.toggle("active", btn === activeBtn);
      btn.setAttribute("aria-selected", btn === activeBtn ? "true" : "false");
    }
  });
  renderConversations();
}

if (filterAllBtn) filterAllBtn.addEventListener("click", () => setFilter("all", filterAllBtn));
if (filterUnreadBtn) filterUnreadBtn.addEventListener("click", () => setFilter("unread", filterUnreadBtn));
if (filterOnlineBtn) filterOnlineBtn.addEventListener("click", () => setFilter("online", filterOnlineBtn));

const themeBtn = document.querySelector("#theme-toggle");
if (themeBtn) {
  themeBtn.addEventListener("click", () => {
    const isDark = document.body.classList.toggle("dark");
    document.body.classList.toggle("light", !isDark);
    try {
      localStorage.setItem("loomi-web-theme", isDark ? "dark" : "light");
    } catch {}
  });
}

const newChatBtn = document.querySelector("#new-chat");
if (newChatBtn) {
  newChatBtn.addEventListener("click", () => {
    if (search) {
      search.focus();
      search.placeholder = "Search contacts…";
    }
  });
}

const signOutBtn = document.querySelector("#sign-out");
if (signOutBtn) signOutBtn.addEventListener("click", () => void signOut());

// Global Event Delegation for Google Login (only active on login page)
document.addEventListener("click", (event) => {
  if (!isLoginPage()) return;
  const target = event.target instanceof Element ? event.target : null;
  const loginMatch = target?.closest(LOGIN_BUTTON_SELECTOR);

  if (loginMatch) {
    event.preventDefault();
    event.stopPropagation();
    void signIn();
  }
}, true);

if (photoButton) photoButton.addEventListener("click", () => photoInput?.click());
if (photoInput) photoInput.addEventListener("change", () => void handlePhotoSelection());

document.addEventListener("keydown", (event) => {
  if (event.key === "/" && document.activeElement !== search && document.activeElement !== messageInput) {
    event.preventDefault();
    if (search) search.focus();
  }
  if (event.key === "Escape" && window.matchMedia("(max-width: 760px)").matches) {
    if (appShell) appShell.classList.remove("chat-open");
  }
});

try {
  const savedTheme = localStorage.getItem("loomi-web-theme");
  if (savedTheme === "dark") {
    document.body.classList.add("dark");
    document.body.classList.remove("light");
  } else {
    document.body.classList.add("light");
    document.body.classList.remove("dark");
  }
} catch {}

ensureLoginButtonCursor();
authInitPromise = initializeLoomi();
