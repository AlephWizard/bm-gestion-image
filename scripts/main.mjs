import {
  emitSocketCompat,
  offSocketCompat,
  onSocketCompat
} from "./compat/foundry-compat.mjs";

const MODULE_ID = "bm-gestion-image";
const MODULE_SOCKET = `module.${MODULE_ID}`;
const REQUEST_RETENTION_MS = 2 * 60 * 1000;
const IMAGE_DISPLAY_RETRY_DELAYS = Object.freeze([0, 120, 260]);
const IMAGE_DISPLAY_CACHE_TTL_MS = 5 * 60 * 1000;
const IMAGE_DISPLAY_CACHE_MAX = 512;
const SETTING_ENABLE_SHEET_IMAGE_SHARE = "afficher_image_token";
const SETTING_HIDE_SHEET_IMAGE_SHARE_TITLE = "masquer_nom_image_partagee";
const SHEET_IMAGE_SHARE_SOCKET_TYPE = "sheetImageShareRequest";
const SHEET_IMAGE_SHARE_ACK_SOCKET_TYPE = "sheetImageShareAck";
const SHEET_IMAGE_SHARE_ACTION = "montrer_image";
const SHEET_IMAGE_SHARE_REASON = "Partager une image Foundry vers des joueurs cibles.";
const SHEET_IMAGE_SHARE_CONTEXT_MENU_ID = "bjd-sheet-image-share-context-menu";
const SHEET_IMAGE_SHARE_TARGET_MODE_ALL = "all";
const SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION = "selection";
const SHEET_IMAGE_SHARE_DISABLED_DETAIL = `Option ${SETTING_ENABLE_SHEET_IMAGE_SHARE} desactivee`;
const SHEET_IMAGE_SHARE_CONTEXT_EVENT_FLAG = "__bjdSheetImageShareContextHandled";
const SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_CLASS = "bjd-sheet-image-share-popout-hide-title";
const SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_RETRY_MS = 40;
const SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_RETRY_COUNT = 8;
const LOCAL_ITEM_IMAGE_PREVIEW_TYPES = new Set(["aptitude", "arme", "objet", "pouvoir", "protection", "ration", "soin"]);
const PROCESSED_REQUESTS = new Map();
const DISPLAYABLE_IMAGE_CACHE = new Map();

// Windows are built by the Bloodman system: a DialogV2 in its own look.
function createDialog(config, options = undefined) {
  const bloodmanCreateDialog = globalThis.game?.bloodman?.createDialog;
  if (typeof bloodmanCreateDialog !== "function") {
    console.warn(`[${MODULE_ID}] fenetre impossible : systeme Bloodman 0.16.0 ou plus requis.`);
    return null;
  }
  return bloodmanCreateDialog(config, options);
}

function t(key, fallback, data = null) {
  const localized = data
    ? game?.i18n?.format?.(key, data)
    : game?.i18n?.localize?.(key);
  if (localized && localized !== key) return localized;
  return fallback;
}

function escapeHtml(value) {
  const raw = String(value ?? "");
  if (foundry.utils?.escapeHTML) return foundry.utils.escapeHTML(raw);
  return raw.replace(/[&<>"']/g, chr => (
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#039;" }[chr] || chr)
  ));
}

function rememberRequest(requestId) {
  const id = String(requestId || "").trim();
  if (!id) return;
  const now = Date.now();
  PROCESSED_REQUESTS.set(id, now);
  for (const [key, value] of PROCESSED_REQUESTS.entries()) {
    if (now - value > REQUEST_RETENTION_MS) PROCESSED_REQUESTS.delete(key);
  }
}

function wasRequestProcessed(requestId) {
  const id = String(requestId || "").trim();
  if (!id) return false;
  return PROCESSED_REQUESTS.has(id);
}

function buildScopedRequestId(scope, requestId) {
  const rawScope = String(scope || "").trim();
  const rawId = String(requestId || "").trim();
  if (!rawScope || !rawId) return "";
  return `${rawScope}:${rawId}`;
}

function rememberScopedRequest(scope, requestId) {
  const scopedId = buildScopedRequestId(scope, requestId);
  if (!scopedId) return;
  rememberRequest(scopedId);
}

function wasScopedRequestProcessed(scope, requestId) {
  const scopedId = buildScopedRequestId(scope, requestId);
  if (!scopedId) return false;
  return wasRequestProcessed(scopedId);
}

function normalizeVoyanceAnswer(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "oui" ? "oui" : "non";
}

async function canDisplayImageSource(src) {
  const candidate = String(src || "").trim();
  if (!candidate) return false;
  return new Promise(resolve => {
    const img = new Image();
    const done = ok => {
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = candidate;
  });
}

function pruneDisplayableImageCache(now = Date.now()) {
  for (const [src, timestamp] of DISPLAYABLE_IMAGE_CACHE.entries()) {
    if (!Number.isFinite(timestamp) || (now - timestamp) > IMAGE_DISPLAY_CACHE_TTL_MS) {
      DISPLAYABLE_IMAGE_CACHE.delete(src);
    }
  }
  if (DISPLAYABLE_IMAGE_CACHE.size <= IMAGE_DISPLAY_CACHE_MAX) return;
  const overflow = DISPLAYABLE_IMAGE_CACHE.size - IMAGE_DISPLAY_CACHE_MAX;
  const oldest = Array.from(DISPLAYABLE_IMAGE_CACHE.entries())
    .sort((a, b) => a[1] - b[1])
    .slice(0, overflow);
  for (const [src] of oldest) DISPLAYABLE_IMAGE_CACHE.delete(src);
}

function rememberDisplayableImageSource(src) {
  const candidate = String(src || "").trim();
  if (!candidate) return;
  DISPLAYABLE_IMAGE_CACHE.set(candidate, Date.now());
  if (DISPLAYABLE_IMAGE_CACHE.size > IMAGE_DISPLAY_CACHE_MAX) pruneDisplayableImageCache();
}

function isDisplayableImageSourceCached(src) {
  const candidate = String(src || "").trim();
  if (!candidate) return false;
  pruneDisplayableImageCache();
  const timestamp = DISPLAYABLE_IMAGE_CACHE.get(candidate);
  if (!Number.isFinite(timestamp)) return false;
  if ((Date.now() - timestamp) > IMAGE_DISPLAY_CACHE_TTL_MS) {
    DISPLAYABLE_IMAGE_CACHE.delete(candidate);
    return false;
  }
  return true;
}

function waitMs(delayMs) {
  const timeout = Math.max(0, Math.floor(Number(delayMs) || 0));
  return new Promise(resolve => setTimeout(resolve, timeout));
}

async function canDisplayImageSourceWithRetry(src, retryDelays = IMAGE_DISPLAY_RETRY_DELAYS) {
  const candidate = String(src || "").trim();
  if (!candidate) return false;
  if (isDisplayableImageSourceCached(candidate)) return true;
  for (const delay of retryDelays) {
    if (delay > 0) await waitMs(delay);
    if (await canDisplayImageSource(candidate)) {
      rememberDisplayableImageSource(candidate);
      return true;
    }
  }
  return false;
}

function isSheetImageShareEnabled() {
  return Boolean(game.settings?.get?.(MODULE_ID, SETTING_ENABLE_SHEET_IMAGE_SHARE));
}

function shouldHideSheetImageShareTitle() {
  return Boolean(game.settings?.get?.(MODULE_ID, SETTING_HIDE_SHEET_IMAGE_SHARE_TITLE));
}

function canCurrentUserInitiateSheetImageShare() {
  const user = game.user;
  if (!user) return false;
  if (user.isGM) return true;
  const assistantRole = Number(CONST?.USER_ROLES?.ASSISTANT ?? 3);
  const userRole = Number(user.role);
  return Number.isFinite(userRole) && userRole >= assistantRole;
}

function normalizeLocalItemImagePreviewType(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized || !LOCAL_ITEM_IMAGE_PREVIEW_TYPES.has(normalized)) return "";
  return normalized;
}

function buildLocalItemImagePreviewMeta({ item = null, itemId = "", itemType = "", itemName = "" } = {}) {
  const normalizedType = normalizeLocalItemImagePreviewType(itemType || item?.type);
  if (!normalizedType) return null;
  const normalizedId = String(itemId || item?.id || "").trim();
  const normalizedName = String(itemName || item?.name || "").trim();
  return {
    itemId: normalizedId,
    itemType: normalizedType,
    itemName: normalizedName || "Image"
  };
}

function resolveSheetItemDocument(app) {
  const candidates = [app?.item, app?.document, app?.object];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (normalizeLocalItemImagePreviewType(candidate?.type)) return candidate;
  }
  return null;
}

function resolveLocalItemImagePreviewMeta(app, imageEl) {
  if (!(imageEl instanceof HTMLImageElement)) return null;
  if (!imageEl.closest(".app.sheet, .sheet")) return null;

  if (imageEl.matches(".bm-item-img-el") || imageEl.closest(".bm-item-img")) {
    const directItem = resolveSheetItemDocument(app);
    const meta = buildLocalItemImagePreviewMeta({ item: directItem });
    if (meta) return meta;
  }

  const actorItems = app?.actor?.items;

  const itemRow = imageEl.closest(".item[data-item-id]");
  if (itemRow) {
    const itemId = String(itemRow.dataset.itemId || "").trim();
    const actorItem = itemId && typeof actorItems?.get === "function" ? actorItems.get(itemId) : null;
    const meta = buildLocalItemImagePreviewMeta({
      item: actorItem,
      itemId,
      itemType: itemRow.dataset.itemType,
      itemName: itemRow.querySelector(".bm-item-title, .item-name")?.textContent
    });
    if (meta) return meta;
  }

  const linkedItemRow = imageEl.closest(".equiper-avec-item[data-linked-child-item-id]");
  if (linkedItemRow) {
    const itemId = String(linkedItemRow.dataset.linkedChildItemId || "").trim();
    const actorItem = itemId && typeof actorItems?.get === "function" ? actorItems.get(itemId) : null;
    const meta = buildLocalItemImagePreviewMeta({
      item: actorItem,
      itemId,
      itemType: actorItem?.type,
      itemName: actorItem?.name || linkedItemRow.querySelector(".equiper-avec-name")?.textContent
    });
    if (meta) return meta;
  }

  const templateItemRow = imageEl.closest(".bm-item-equiper-avec-entry");
  if (templateItemRow) {
    const sourceUuid = String(
      templateItemRow.querySelector(".bm-item-equiper-avec-name")?.dataset?.sourceUuid || ""
    ).trim();
    let sourceItem = null;
    if (sourceUuid && typeof fromUuidSync === "function") {
      try {
        sourceItem = fromUuidSync(sourceUuid);
      } catch (_error) {
        sourceItem = null;
      }
    }
    const meta = buildLocalItemImagePreviewMeta({
      item: sourceItem,
      itemId: sourceItem?.id,
      itemType: sourceItem?.type,
      itemName: sourceItem?.name || templateItemRow.querySelector(".bm-item-equiper-avec-name")?.textContent
    });
    if (meta) return meta;
  }

  return null;
}

function getSheetImageSharePlayerUsers({ includeInactive = false } = {}) {
  return (game.users?.contents || []).filter(user => {
    if (!user || user.isGM) return false;
    if (includeInactive) return true;
    return Boolean(user.active);
  });
}

function normalizeSheetImageSharePacketTargetUserIds(userIds) {
  if (!Array.isArray(userIds)) return [];
  const normalized = userIds
    .map(value => String(value || "").trim())
    .filter(Boolean);
  return [...new Set(normalized)];
}

function normalizeSheetImageShareTargetUserIds(userIds, { includeInactive = false } = {}) {
  const candidates = normalizeSheetImageSharePacketTargetUserIds(userIds);
  if (candidates.length === 0) return [];
  const allowedUsers = getSheetImageSharePlayerUsers({ includeInactive });
  const allowedIds = new Set(allowedUsers.map(user => String(user.id || "").trim()).filter(Boolean));
  return candidates.filter(userId => allowedIds.has(userId));
}

function isLocalUserTargetedBySheetImageShare(targetUserIds = []) {
  const localUserId = String(game.user?.id || "").trim();
  if (!localUserId) return false;
  if (game.user?.isGM) return false;
  if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) return true;
  return targetUserIds.includes(localUserId);
}

function buildSheetImageShareErrorPayload(detail = SHEET_IMAGE_SHARE_DISABLED_DETAIL) {
  return {
    action: SHEET_IMAGE_SHARE_ACTION,
    etat: "erreur",
    detail: String(detail || SHEET_IMAGE_SHARE_DISABLED_DETAIL)
  };
}

function hashSheetImageIdentifier(value) {
  const source = String(value || "");
  let hash = 0;
  for (let index = 0; index < source.length; index += 1) {
    hash = (hash * 31 + source.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(16) || "0";
}

function normalizeSheetImageSource(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^(data:image\/|blob:)/i.test(raw)) return raw;
  try {
    const url = new URL(raw, window.location.href);
    if (url.origin === window.location.origin) {
      const path = `${url.pathname || ""}${url.search || ""}${url.hash || ""}`.replace(/^\/+/, "");
      return path || raw;
    }
  } catch (_error) {
    // Keep original value if URL normalization fails.
  }
  return raw;
}

function stripPathQueryAndHash(value) {
  const normalized = normalizeSheetImageSource(value);
  if (!normalized) return "";
  if (/^(data:image\/|blob:)/i.test(normalized)) return normalized;
  return normalized.split(/[?#]/, 1)[0];
}

function getSheetImageSource(imageEl) {
  const candidates = [
    imageEl?.getAttribute?.("src"),
    imageEl?.dataset?.src,
    imageEl?.dataset?.originalSrc,
    imageEl?.currentSrc,
    imageEl?.src
  ]
    .map(normalizeSheetImageSource)
    .filter(Boolean);
  const stableCandidate = candidates.find(src => !/^blob:/i.test(src));
  return stableCandidate || candidates[0] || "";
}

function getSheetImageShareFallbackTitle(imageSrc) {
  const basePath = stripPathQueryAndHash(imageSrc) || imageSrc;
  const rawName = String(basePath.split("/").pop() || "").trim();
  return rawName || "Image";
}

function buildSheetImageShareContext(app, imageEl) {
  if (!(imageEl instanceof HTMLImageElement)) return null;
  const actor = app?.actor;
  const imageSrc = getSheetImageSource(imageEl);
  if (!imageSrc) return null;
  const actorId = String(actor?.id || "").trim();
  const actorType = String(actor?.type || "").trim();
  const actorName = String(actor?.name || "").trim();
  const appId = String(app?.id || "").trim();
  const appTitle = String(
    app?.title
      || imageEl.closest?.(".window-app")?.querySelector?.(".window-title")?.textContent
      || ""
  ).trim();
  const explicitImageId = String(imageEl?.dataset?.imageId || imageEl?.getAttribute?.("data-image-id") || "").trim();
  const seedBase = stripPathQueryAndHash(imageSrc) || imageSrc;
  const idSeed = explicitImageId || `${actorId}:${appId}:${seedBase}`;
  const imageId = explicitImageId || `img-${hashSheetImageIdentifier(idSeed)}`;
  const imageTitle = String(
    imageEl?.alt
      || imageEl?.title
      || imageEl?.dataset?.tooltip
      || imageEl?.getAttribute?.("aria-label")
      || actorName
      || appTitle
      || getSheetImageShareFallbackTitle(imageSrc)
      || "Image"
  ).trim() || "Image";
  return {
    imageId,
    imageSrc,
    imageTitle,
    actorId,
    actorType,
    actorName
  };
}

function buildLocalItemImagePreviewContext(app, imageEl) {
  const itemMeta = resolveLocalItemImagePreviewMeta(app, imageEl);
  if (!itemMeta) return null;
  const context = buildSheetImageShareContext(app, imageEl);
  if (!context) return null;
  return {
    ...context,
    imageId: itemMeta.itemId ? `item-${itemMeta.itemId}` : context.imageId,
    imageTitle: itemMeta.itemName || context.imageTitle,
    itemId: itemMeta.itemId,
    itemType: itemMeta.itemType,
    itemName: itemMeta.itemName
  };
}

function getSheetImageShareDialogRoot(html) {
  if (!html) return null;
  if (html instanceof HTMLElement) return html;
  if (html[0] instanceof HTMLElement) return html[0];
  return null;
}

function getRenderedChatMessageRoot(html) {
  if (!html) return null;
  if (html instanceof HTMLElement) return html;
  if (html[0] instanceof HTMLElement) return html[0];
  if (typeof html.get === "function") {
    const first = html.get(0);
    if (first instanceof HTMLElement) return first;
  }
  return null;
}

function applySharedImagePopoutHiddenTitle(popoutOrHtml) {
  const root = getRenderedChatMessageRoot(popoutOrHtml?.element || popoutOrHtml);
  if (!root) return false;
  root.classList.add(SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_CLASS);
  const titleElement = root.querySelector(".window-title, .header-title, .window-header h4");
  if (titleElement) titleElement.textContent = "";
  return true;
}

function scheduleSharedImagePopoutHiddenTitle(popout) {
  let remaining = SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_RETRY_COUNT;
  const applyWithRetry = () => {
    if (applySharedImagePopoutHiddenTitle(popout)) return;
    if (remaining <= 0) return;
    remaining -= 1;
    setTimeout(applyWithRetry, SHEET_IMAGE_SHARE_POPOUT_HIDE_TITLE_RETRY_MS);
  };
  applyWithRetry();
}

function bindSharedImagePopoutHiddenTitle(popout) {
  if (!popout) return;
  if (typeof Hooks?.on === "function" && typeof Hooks?.off === "function") {
    const hookId = Hooks.on("renderImagePopout", (app, html) => {
      if (app !== popout) return;
      applySharedImagePopoutHiddenTitle(html);
      Hooks.off("renderImagePopout", hookId);
    });
  }
  scheduleSharedImagePopoutHiddenTitle(popout);
}

function emitSheetImageSharePacket(packet, scope = "request") {
  if (!packet) return false;
  const emitted = emitSocketCompat(MODULE_SOCKET, packet);
  if (!emitted) {
    console.warn(`[${MODULE_ID}] sheet-image-share emit failed`, { scope, packet });
    return false;
  }
  console.debug(`[${MODULE_ID}] sheet-image-share emit`, {
    scope,
    type: packet.type,
    action: packet.action,
    imageId: packet.imageId,
    etat: packet.etat || "pending"
  });
  return true;
}

async function showSharedSheetImage(data = {}) {
  const imageSrc = String(data.imageSrc || "").trim();
  if (!imageSrc) return { shown: false, detail: "Source image manquante." };
  // Namespaced class: the global ImagePopout name disappears in Foundry 15.
  const ImagePopoutClass = foundry?.applications?.apps?.ImagePopout;
  if (typeof ImagePopoutClass !== "function") {
    return { shown: false, detail: "ImagePopout indisponible." };
  }
  const isDataOrBlob = /^(data:image\/|blob:)/i.test(imageSrc);
  if (!isDataOrBlob) {
    const displayable = await canDisplayImageSourceWithRetry(imageSrc, [0, 120, 260]);
    if (!displayable) {
      // Non-blocking preflight: some valid Foundry paths or remote URLs can fail
      // this probe transiently, while ImagePopout still succeeds.
      console.warn(`[${MODULE_ID}] sheet-image-share preflight failed, trying ImagePopout anyway`, { imageSrc });
    }
  }
  try {
    const hideTitle = shouldHideSheetImageShareTitle();
    const title = hideTitle
      ? ""
      : (String(data.imageTitle || data.actorName || "Image").trim() || "Image");
    const popout = new ImagePopoutClass({ src: imageSrc, window: { title }, showTitle: !hideTitle });
    if (hideTitle) bindSharedImagePopoutHiddenTitle(popout);
    popout.render(true);
    return { shown: true, detail: "Image affichee." };
  } catch (error) {
    console.warn(`[${MODULE_ID}] sheet-image-share display failed`, { imageSrc, error });
    return { shown: false, detail: "Affichage de l'image impossible." };
  }
}

function openLocalItemImagePreview(context) {
  if (!context) return false;
  void showSharedSheetImage(context).then(result => {
    if (result?.shown) return;
    const detail = String(result?.detail || "Affichage de l'image impossible.").trim();
    if (detail) ui.notifications?.warn(detail);
  });
  return true;
}

// The image as a chat message: the players find it again in the chat history. A click on it
// opens it in a window.
async function postSheetImageToChat(context) {
  const imageSrc = String(context?.imageSrc || "").trim();
  if (!imageSrc) return null;
  const title = shouldHideSheetImageShareTitle() ? "" : String(context?.imageTitle || "").trim();
  const content = `<figure class="bjd-image-chat-card">
    <img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(title)}" />
    ${title ? `<figcaption>${escapeHtml(title)}</figcaption>` : ""}
  </figure>`;
  try {
    return await ChatMessage.create({
      speaker: ChatMessage.getSpeaker(),
      content,
      flags: { [MODULE_ID]: { imageChatCard: true } }
    });
  } catch (error) {
    console.warn(`[${MODULE_ID}] image chat message failed`, error);
    ui.notifications?.error(t("BJD.SheetImageShare.ChatFailed", "Envoi de l'image dans le chat impossible."));
    return null;
  }
}

function requestSheetImageShare(context, options = {}) {
  if (!isSheetImageShareEnabled()) {
    const payload = buildSheetImageShareErrorPayload();
    ui.notifications?.error(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share blocked`, payload);
    return { ok: false, payload };
  }

  if (!context) {
    const payload = buildSheetImageShareErrorPayload("Aucune image valide a partager.");
    ui.notifications?.error(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share invalid context`, payload);
    return { ok: false, payload };
  }
  if (!canCurrentUserInitiateSheetImageShare()) {
    const payload = buildSheetImageShareErrorPayload("Permissions insuffisantes pour partager une image.");
    ui.notifications?.warn(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share permission blocked`, payload);
    return { ok: false, payload };
  }
  if (/^blob:/i.test(context.imageSrc)) {
    const payload = buildSheetImageShareErrorPayload("Image temporaire non partageable. Enregistrez l'image puis reessayez.");
    ui.notifications?.error(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share unsupported source`, { imageSrc: context.imageSrc });
    return { ok: false, payload };
  }

  const selectionRequested = Array.isArray(options?.targetUserIds);
  const targetUserIds = selectionRequested
    ? normalizeSheetImageShareTargetUserIds(options.targetUserIds)
    : [];
  if (selectionRequested && targetUserIds.length === 0) {
    const payload = buildSheetImageShareErrorPayload("Selection de joueurs vide. Choisissez au moins un joueur.");
    ui.notifications?.warn(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share empty targets`, { imageId: context.imageId });
    return { ok: false, payload };
  }

  const requesterId = String(game.user?.id || "").trim();
  const requestId = foundry.utils?.randomID ? foundry.utils.randomID() : Math.random().toString(36).slice(2);
  const packet = {
    type: SHEET_IMAGE_SHARE_SOCKET_TYPE,
    action: SHEET_IMAGE_SHARE_ACTION,
    reason: SHEET_IMAGE_SHARE_REASON,
    requestId,
    imageId: context.imageId,
    imageSrc: context.imageSrc,
    imageTitle: context.imageTitle,
    actorId: context.actorId,
    actorType: context.actorType,
    actorName: context.actorName,
    targetMode: selectionRequested ? SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION : SHEET_IMAGE_SHARE_TARGET_MODE_ALL,
    targetUserIds,
    envoyeur: requesterId,
    etat: "demande"
  };

  console.debug(`[${MODULE_ID}] sheet-image-share reason`, {
    reason: SHEET_IMAGE_SHARE_REASON,
    action: packet.action,
    minimal: {
      imageId: packet.imageId,
      envoyeur: packet.envoyeur,
      targetMode: packet.targetMode,
      targetCount: packet.targetUserIds.length
    }
  });

  const emitted = emitSheetImageSharePacket(packet, "request");
  const validation = {
    action: SHEET_IMAGE_SHARE_ACTION,
    imageId: packet.imageId,
    envoyeur: packet.envoyeur,
    etat: emitted ? "ok" : "erreur",
    detail: emitted ? "Emission envoyee." : "Emission socket echouee."
  };
  if (emitted) {
    console.debug(`[${MODULE_ID}] sheet-image-share request validation`, validation);
  } else {
    console.warn(`[${MODULE_ID}] sheet-image-share request validation`, validation);
    ui.notifications?.error(validation.detail);
  }
  return { ok: emitted, payload: validation };
}

function openSheetImageShareDialog(app, imageEl, presetContext = null) {
  if (typeof globalThis.game?.bloodman?.createDialog !== "function") return { ok: false, payload: null };
  if (!isSheetImageShareEnabled()) {
    const payload = buildSheetImageShareErrorPayload();
    ui.notifications?.error(payload.detail);
    console.warn(`[${MODULE_ID}] sheet-image-share dialog blocked`, payload);
    return { ok: false, payload };
  }
  if (!canCurrentUserInitiateSheetImageShare()) {
    const payload = buildSheetImageShareErrorPayload("Permissions insuffisantes pour partager une image.");
    ui.notifications?.warn(payload.detail);
    return { ok: false, payload };
  }
  const context = presetContext || buildSheetImageShareContext(app, imageEl);
  if (!context) {
    const payload = buildSheetImageShareErrorPayload("Aucune image valide a partager.");
    ui.notifications?.error(payload.detail);
    return { ok: false, payload };
  }
  const players = getSheetImageSharePlayerUsers();
  if (players.length === 0) {
    const detail = t("BJD.SheetImageShare.NoPlayers", "Aucun joueur actif disponible pour recevoir l'image.");
    ui.notifications?.warn(detail);
    return { ok: false, payload: buildSheetImageShareErrorPayload(detail) };
  }

  const title = t("BJD.SheetImageShare.Title", "Montrer l'image");
  const prompt = t("BJD.SheetImageShare.Prompt", "Choisissez les joueurs qui verront cette image.");
  const modeAllLabel = t("BJD.SheetImageShare.ModeAll", "Tous les joueurs");
  const modeSelectedLabel = t("BJD.SheetImageShare.ModeSelected", "Joueurs selectionnes");
  const playersLabel = t("BJD.SheetImageShare.PlayersLabel", "Joueurs cibles");
  const showLabel = t("BJD.SheetImageShare.ShowToPlayers", "Montrer l'image");
  const cancelLabel = t("BJD.SheetImageShare.Cancel", "Annuler");
  const selectionRequired = t("BJD.SheetImageShare.SelectAtLeastOne", "Selectionnez au moins un joueur.");
  const escapedPrompt = escapeHtml(prompt);
  const escapedTitle = escapeHtml(context.imageTitle);
  const escapedModeAll = escapeHtml(modeAllLabel);
  const escapedModeSelected = escapeHtml(modeSelectedLabel);
  const escapedPlayersLabel = escapeHtml(playersLabel);
  const playersRows = players
    .map(user => {
      const userId = String(user.id || "").trim();
      const escapedUserId = escapeHtml(userId);
      const escapedName = escapeHtml(String(user.name || "Joueur"));
      return (
        `<label class="bjd-sheet-image-share-target">`
        + `<input type="checkbox" name="bjd-image-share-target" value="${escapedUserId}" disabled />`
        + `<span class="bjd-sheet-image-share-target-name">${escapedName}</span>`
        + `</label>`
      );
    })
    .join("");
  const content = `
    <div class="bjd-sheet-image-share-dialog">
      <div class="bjd-sheet-image-share-dialog-head">
        <p class="bjd-sheet-image-share-prompt">${escapedPrompt}</p>
        <p class="bjd-sheet-image-share-image-title">${escapedTitle}</p>
      </div>
      <div class="bjd-sheet-image-share-modes">
        <label class="bjd-sheet-image-share-mode">
          <input type="radio" name="bjd-image-share-mode" value="${SHEET_IMAGE_SHARE_TARGET_MODE_ALL}" checked />
          <span>${escapedModeAll}</span>
        </label>
        <label class="bjd-sheet-image-share-mode">
          <input type="radio" name="bjd-image-share-mode" value="${SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION}" />
          <span>${escapedModeSelected}</span>
        </label>
      </div>
      <div class="bjd-sheet-image-share-targets">
        <p class="bjd-sheet-image-share-targets-title">${escapedPlayersLabel}</p>
        ${playersRows}
      </div>
    </div>
  `;
  const dialog = createDialog({
    title,
    content,
    buttons: {
      show: {
        label: showLabel,
        callback: html => {
          const root = getSheetImageShareDialogRoot(html);
          const modeValue = String(
            root?.querySelector?.("input[name='bjd-image-share-mode']:checked")?.value
            || SHEET_IMAGE_SHARE_TARGET_MODE_ALL
          ).trim();
          const selectedIds = Array.from(root?.querySelectorAll?.("input[name='bjd-image-share-target']:checked") || [])
            .map(input => String(input?.value || "").trim())
            .filter(Boolean);
          if (modeValue === SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION && selectedIds.length === 0) {
            ui.notifications?.warn(selectionRequired);
            return false;
          }
          const result = requestSheetImageShare(
            context,
            modeValue === SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION ? { targetUserIds: selectedIds } : {}
          );
          if (!result.ok) {
            console.warn(`[${MODULE_ID}] sheet-image-share request not retried`, result.payload);
            return false;
          }
          return true;
        }
      },
      cancel: {
        label: cancelLabel
      }
    },
    default: "show",
    render: html => {
      const root = getSheetImageShareDialogRoot(html);
      if (!root) return;
      const appElement = root.closest(".app, .application");
      if (appElement) appElement.classList.add("bjd-sheet-image-share-dialog-app");
      const modeInputs = Array.from(root.querySelectorAll("input[name='bjd-image-share-mode']"));
      const targetInputs = Array.from(root.querySelectorAll("input[name='bjd-image-share-target']"));
      const syncTargetDisabledState = () => {
        const modeValue = String(
          root.querySelector("input[name='bjd-image-share-mode']:checked")?.value
          || SHEET_IMAGE_SHARE_TARGET_MODE_ALL
        ).trim();
        const enabled = modeValue === SHEET_IMAGE_SHARE_TARGET_MODE_SELECTION;
        for (const input of targetInputs) {
          input.disabled = !enabled;
          if (!enabled) input.checked = false;
        }
      };
      for (const modeInput of modeInputs) {
        modeInput.addEventListener("change", syncTargetDisabledState);
      }
      syncTargetDisabledState();
    }
  });
  dialog?.render(true);
  return { ok: true, payload: { imageId: context.imageId } };
}

function closeSheetImageShareContextMenu() {
  const listeners = globalThis.__bjdSheetImageShareContextMenuListeners;
  if (listeners) {
    if (listeners.pointerdown) document.removeEventListener("pointerdown", listeners.pointerdown, true);
    if (listeners.contextmenu) document.removeEventListener("contextmenu", listeners.contextmenu, true);
    if (listeners.keydown) document.removeEventListener("keydown", listeners.keydown, true);
    if (listeners.resize) window.removeEventListener("resize", listeners.resize, true);
    delete globalThis.__bjdSheetImageShareContextMenuListeners;
  }
  const menu = document.getElementById(SHEET_IMAGE_SHARE_CONTEXT_MENU_ID);
  if (menu) menu.remove();
}

function resolveSheetImageShareContextApp(imageEl) {
  const appElement = imageEl?.closest?.(".application, .app");
  const appId = String(appElement?.dataset?.appid || appElement?.id || "").trim();
  if (!appId) return null;
  const appV2 = foundry?.applications?.instances?.get?.(appId);
  if (appV2) return appV2;
  const appById = ui?.windows?.[appId];
  if (appById) return appById;
  for (const app of Object.values(ui.windows || {})) {
    const candidateId = String(app?.id || "").trim();
    if (candidateId && candidateId === appId) return app;
  }
  return null;
}

// One right-click menu for every image of a character, NPC or item sheet: "Voir l'image" opens it
// for me only, "Montrer l'image" (GM and assistants, when sharing is enabled) shows it to players.
function openSheetImageShareContextMenu(app, imageEl, clientX = 0, clientY = 0, context = null) {
  closeSheetImageShareContextMenu();
  const menu = document.createElement("div");
  menu.id = SHEET_IMAGE_SHARE_CONTEXT_MENU_ID;
  menu.className = "bjd-sheet-image-share-context-menu";
  menu.setAttribute("role", "menu");
  const addEntry = (icon, label, onClick) => {
    const entry = document.createElement("button");
    entry.type = "button";
    entry.className = "bjd-sheet-image-share-context-item";
    entry.setAttribute("role", "menuitem");
    entry.innerHTML = `<i class="${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span>`;
    entry.addEventListener("click", () => {
      closeSheetImageShareContextMenu();
      onClick();
    });
    menu.appendChild(entry);
  };
  const viewContext = context || buildSheetImageShareContext(app, imageEl);
  if (viewContext) {
    addEntry("fa-solid fa-eye", t("BJD.SheetImageShare.ContextView", "Voir l'image"), () => openLocalItemImagePreview(viewContext));
  }
  if (viewContext && isSheetImageShareEnabled() && canCurrentUserInitiateSheetImageShare()) {
    addEntry("fa-solid fa-users", t("BJD.SheetImageShare.ContextShowAll", "Montrer à tous les joueurs"), () => requestSheetImageShare(viewContext, {}));
    addEntry("fa-solid fa-user-check", t("BJD.SheetImageShare.ContextAction", "Montrer à certains joueurs"), () => openSheetImageShareDialog(app, imageEl, viewContext));
    addEntry("fa-solid fa-comment", t("BJD.SheetImageShare.ContextChat", "Envoyer dans le chat"), () => void postSheetImageToChat(viewContext));
  }
  if (!menu.children.length) return;
  document.body.appendChild(menu);

  const margin = 8;
  const viewportWidth = Math.max(document.documentElement.clientWidth, window.innerWidth || 0);
  const viewportHeight = Math.max(document.documentElement.clientHeight, window.innerHeight || 0);
  let left = Math.max(margin, Math.floor(Number(clientX) || 0));
  let top = Math.max(margin, Math.floor(Number(clientY) || 0));
  const rect = menu.getBoundingClientRect();
  if ((left + rect.width + margin) > viewportWidth) left = Math.max(margin, viewportWidth - rect.width - margin);
  if ((top + rect.height + margin) > viewportHeight) top = Math.max(margin, viewportHeight - rect.height - margin);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const closeFromOutsidePointerDown = ev => {
    if (menu.contains(ev.target)) return;
    closeSheetImageShareContextMenu();
  };
  const closeFromOutsideContextMenu = ev => {
    if (menu.contains(ev.target)) return;
    closeSheetImageShareContextMenu();
  };
  const closeFromEscape = ev => {
    if (ev.key !== "Escape") return;
    closeSheetImageShareContextMenu();
  };
  const closeFromResize = () => closeSheetImageShareContextMenu();

  globalThis.__bjdSheetImageShareContextMenuListeners = {
    pointerdown: closeFromOutsidePointerDown,
    contextmenu: closeFromOutsideContextMenu,
    keydown: closeFromEscape,
    resize: closeFromResize
  };

  document.addEventListener("pointerdown", closeFromOutsidePointerDown, true);
  document.addEventListener("contextmenu", closeFromOutsideContextMenu, true);
  document.addEventListener("keydown", closeFromEscape, true);
  window.addEventListener("resize", closeFromResize, true);
}

function handleGlobalSheetImageShareContextMenu(event) {
  if (event?.[SHEET_IMAGE_SHARE_CONTEXT_EVENT_FLAG] === true) return;
  if (event?.defaultPrevented) return;
  if (!(event?.target instanceof Element)) return;
  if (event.target.closest(`#${SHEET_IMAGE_SHARE_CONTEXT_MENU_ID}`)) return;

  // Only the images of a sheet window: elsewhere (sidebar, journal...) Foundry keeps its own menus.
  const imageEl = event.target.closest("img");
  if (!(imageEl instanceof HTMLImageElement) || !imageEl.closest(".sheet")) {
    closeSheetImageShareContextMenu();
    return;
  }

  const app = resolveSheetImageShareContextApp(imageEl);
  const context = buildLocalItemImagePreviewContext(app, imageEl) || buildSheetImageShareContext(app, imageEl);
  if (!context || /^blob:/i.test(context.imageSrc)) {
    closeSheetImageShareContextMenu();
    return;
  }

  try {
    event[SHEET_IMAGE_SHARE_CONTEXT_EVENT_FLAG] = true;
  } catch (_error) {
    // Some event objects may be non-extensible; safe to ignore.
  }
  event.preventDefault();
  event.stopPropagation();
  openSheetImageShareContextMenu(app, imageEl, event.clientX, event.clientY, context);
}

function registerGlobalSheetImageShareContextMenu() {
  const previousHandlers = globalThis.__bjdSheetImageShareContextHandlers;
  if (previousHandlers?.window) {
    window.removeEventListener("contextmenu", previousHandlers.window, true);
  }
  if (previousHandlers?.document) {
    document.removeEventListener("contextmenu", previousHandlers.document, true);
  }
  const previousHandler = globalThis.__bjdSheetImageShareContextHandler;
  if (previousHandler) {
    document.removeEventListener("contextmenu", previousHandler, true);
    window.removeEventListener("contextmenu", previousHandler, true);
  }
  const handler = event => handleGlobalSheetImageShareContextMenu(event);
  document.addEventListener("contextmenu", handler, true);
  globalThis.__bjdSheetImageShareContextHandler = handler;
  globalThis.__bjdSheetImageShareContextHandlers = { document: handler };
}


async function handleSheetImageShareRequest(data, source = "socket") {
  if (!data || data.type !== SHEET_IMAGE_SHARE_SOCKET_TYPE) return false;
  const requestId = String(data.requestId || "").trim();
  if (requestId && wasScopedRequestProcessed(SHEET_IMAGE_SHARE_ACTION, requestId)) return false;
  if (requestId) rememberScopedRequest(SHEET_IMAGE_SHARE_ACTION, requestId);
  const imageId = String(data.imageId || "").trim();
  const requesterId = String(data.envoyeur || "").trim();
  const localUserId = String(game.user?.id || "").trim();
  const targetUserIds = normalizeSheetImageSharePacketTargetUserIds(data.targetUserIds);
  if (!isLocalUserTargetedBySheetImageShare(targetUserIds)) return false;

  if (!isSheetImageShareEnabled()) {
    const ackPacket = {
      type: SHEET_IMAGE_SHARE_ACK_SOCKET_TYPE,
      action: SHEET_IMAGE_SHARE_ACTION,
      requestId,
      imageId,
      requesterId,
      envoyeur: localUserId,
      etat: "erreur",
      detail: SHEET_IMAGE_SHARE_DISABLED_DETAIL
    };
    const ackEmitted = emitSheetImageSharePacket(ackPacket, "ack-disabled");
    console.warn(`[${MODULE_ID}] sheet-image-share receive validation`, {
      source,
      imageId,
      etat: "erreur",
      ackEmitted,
      targetCount: targetUserIds.length,
      detail: SHEET_IMAGE_SHARE_DISABLED_DETAIL
    });
    return false;
  }

  const shown = await showSharedSheetImage(data);
  const ackPacket = {
    type: SHEET_IMAGE_SHARE_ACK_SOCKET_TYPE,
    action: SHEET_IMAGE_SHARE_ACTION,
    requestId,
    imageId,
    requesterId,
    envoyeur: localUserId,
    etat: shown.shown ? "ok" : "erreur",
    detail: shown.detail
  };
  const ackEmitted = emitSheetImageSharePacket(ackPacket, "ack");
  console.debug(`[${MODULE_ID}] sheet-image-share receive validation`, {
    source,
    imageId,
    etat: ackPacket.etat,
    ackEmitted,
    targetCount: targetUserIds.length
  });
  return shown.shown;
}

function handleSheetImageShareAck(data, source = "socket") {
  if (!data || data.type !== SHEET_IMAGE_SHARE_ACK_SOCKET_TYPE) return false;
  const localUserId = String(game.user?.id || "").trim();
  const requesterId = String(data.requesterId || "").trim();
  if (requesterId && localUserId && requesterId !== localUserId) return false;
  const etat = String(data.etat || "").trim().toLowerCase();
  const success = etat === "ok";
  const validation = {
    action: SHEET_IMAGE_SHARE_ACTION,
    imageId: String(data.imageId || "").trim(),
    envoyeur: String(data.envoyeur || "").trim(),
    etat: success ? "ok" : "erreur",
    detail: String(data.detail || "").trim() || (success ? "Affichage confirme." : "Affichage non confirme.")
  };
  if (success) {
    console.debug(`[${MODULE_ID}] sheet-image-share ack validation`, { source, ...validation });
  } else {
    console.warn(`[${MODULE_ID}] sheet-image-share ack validation`, { source, ...validation });
    ui.notifications?.error(validation.detail);
  }
  return success;
}


function registerSocketHandler() {
  const previousHandler = globalThis.__bjdSheetImageShareSocketHandler;
  if (previousHandler) offSocketCompat(MODULE_SOCKET, previousHandler);

  const handler = async data => {
    if (!data) return;
    if (data.type === SHEET_IMAGE_SHARE_SOCKET_TYPE) {
      await handleSheetImageShareRequest(data, "socket");
      return;
    }
    if (data.type === SHEET_IMAGE_SHARE_ACK_SOCKET_TYPE) {
      handleSheetImageShareAck(data, "socket");
    }
  };

  const bound = onSocketCompat(MODULE_SOCKET, handler);
  if (!bound) {
    console.warn(`[${MODULE_ID}] socket binding failed`, { socket: MODULE_SOCKET });
    return;
  }
  globalThis.__bjdSheetImageShareSocketHandler = handler;
}

function registerModuleSettings() {
  game.settings.register(MODULE_ID, SETTING_ENABLE_SHEET_IMAGE_SHARE, {
    name: t("BJD.Settings.SheetImageShare.Name", "Activer Montrer l'image (clic droit)"),
    hint: t(
      "BJD.Settings.SheetImageShare.Hint",
      "Ajoute l'option Montrer l'image sur toutes les images Foundry, avec ciblage des joueurs."
    ),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: value => {
      console.info(`[${MODULE_ID}] setting changed`, {
        setting: SETTING_ENABLE_SHEET_IMAGE_SHARE,
        enabled: Boolean(value)
      });
      if (!value) closeSheetImageShareContextMenu();
    }
  });

  game.settings.register(MODULE_ID, SETTING_HIDE_SHEET_IMAGE_SHARE_TITLE, {
    name: t("BJD.Settings.SheetImageShareHideTitle.Name", "Masquer le nom de l'image partagee"),
    hint: t(
      "BJD.Settings.SheetImageShareHideTitle.Hint",
      "Masque le titre affiche en haut a gauche lors de l'ouverture d'une image partagee."
    ),
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: value => {
      console.info(`[${MODULE_ID}] setting changed`, {
        setting: SETTING_HIDE_SHEET_IMAGE_SHARE_TITLE,
        enabled: Boolean(value)
      });
    }
  });
}

Hooks.once("init", () => {
  registerModuleSettings();

  const api = {
    requestSheetImageShare,
    openSheetImageShareDialog
  };
  const module = game.modules?.get?.(MODULE_ID);
  if (module) module.api = api;
});

function registerSheetImageShareRuntimeBindings() {
  try {
    registerSocketHandler();
  } catch (error) {
    console.warn(`[${MODULE_ID}] socket registration failed`, error);
  }
  try {
    registerGlobalSheetImageShareContextMenu();
  } catch (error) {
    console.error(`[${MODULE_ID}] context menu registration failed`, error);
  }
}

Hooks.on("renderChatMessageHTML", (_message, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  for (const image of root?.querySelectorAll?.(".bjd-image-chat-card img") || []) {
    image.addEventListener("click", () => {
      void showSharedSheetImage({ imageSrc: image.getAttribute("src"), imageTitle: image.alt });
    });
  }
});

Hooks.once("ready", () => {
  registerSheetImageShareRuntimeBindings();
});

Hooks.on("canvasReady", () => {
  try {
    registerGlobalSheetImageShareContextMenu();
  } catch (error) {
    console.error(`[${MODULE_ID}] context menu re-registration failed`, error);
  }
});

export {
  requestSheetImageShare,
  openSheetImageShareDialog
};
