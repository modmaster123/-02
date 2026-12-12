// Cross-browser real-time sync using MQTT 3.1.1 over WebSocket + BroadcastChannel.
// Compatible with static hosting (e.g. GitHub Pages) and Node.js v25+.

export const DEFAULT_BROKERS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
];

const TOPIC_PREFIX = "10k-ime/v1/room/";
const CONNECT_TIMEOUT_MS = 5000;
const PING_INTERVAL_MS = 20000;
const THROTTLE_MS = 30;
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 8000;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function normalize_room(raw) {
  return String(raw ?? "").trim().slice(0, 32);
}

export function random_room() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function random_id(prefix = "ime") {
  let out = prefix;
  while (out.length < 16) out += Math.floor(Math.random() * 16).toString(16);
  return out.slice(0, 16);
}

// ------------------------------------------------------------ MQTT 3.1.1 framing

function encode_len(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

function decode_len(buf, offset) {
  let mult = 1;
  let val = 0;
  let i = offset;
  while (i < buf.length) {
    const b = buf[i++];
    val += (b & 0x7f) * mult;
    if ((b & 0x80) === 0) return [val, i];
    mult *= 128;
    if (mult > 128 * 128 * 128) return [-1, -1];
  }
  return [-1, -1]; // incomplete
}

function make_packet(header_byte, payload) {
  const len_bytes = encode_len(payload.length);
  const pkt = new Uint8Array(1 + len_bytes.length + payload.length);
  pkt[0] = header_byte;
  for (let i = 0; i < len_bytes.length; i++) pkt[1 + i] = len_bytes[i];
  pkt.set(payload, 1 + len_bytes.length);
  return pkt;
}

function utf8_field(str) {
  const bytes = enc.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function pkt_connect(mqtt_id) {
  // Protocol Name "MQTT", Level 4 (3.1.1), Flags 0x02 (Clean Session), Keep Alive 30s
  const vh = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x1e]);
  const id_f = utf8_field(mqtt_id);
  const payload = new Uint8Array(vh.length + id_f.length);
  payload.set(vh, 0);
  payload.set(id_f, vh.length);
  return make_packet(0x10, payload);
}

function pkt_subscribe(topic, packet_id = 1) {
  const topic_f = utf8_field(topic);
  const payload = new Uint8Array(2 + topic_f.length + 1);
  payload[0] = (packet_id >> 8) & 0xff;
  payload[1] = packet_id & 0xff;
  payload.set(topic_f, 2);
  payload[2 + topic_f.length] = 0x00; // QoS 0
  return make_packet(0x82, payload); // lower nibble MUST be 0x02
}

function pkt_publish(topic, json_str, retain = false) {
  const topic_f = utf8_field(topic);
  const msg_bytes = enc.encode(json_str);
  const payload = new Uint8Array(topic_f.length + msg_bytes.length);
  payload.set(topic_f, 0);
  payload.set(msg_bytes, topic_f.length);
  return make_packet(retain ? 0x31 : 0x30, payload);
}

const PKT_PINGREQ = new Uint8Array([0xc0, 0x00]);

function resolve_brokers(explicit) {
  if (Array.isArray(explicit)) return explicit;
  try {
    const param = new URLSearchParams(globalThis.location?.search ?? "").get("broker");
    if (param && param.trim()) return [param.trim()];
  } catch {}
  return DEFAULT_BROKERS;
}

/**
 * Create a cross-browser room sync client.
 * @param {{
 *   role: "typer" | "display",
 *   on_state?: (state: {before: string, waiting: string, after: string}) => void,
 *   on_status?: (status: {active: boolean, room: string, connected: boolean}) => void,
 *   brokers?: string[],
 *   use_broadcast?: boolean,
 * }} opts
 */
export function create_sync({
  role,
  on_state,
  on_status,
  brokers,
  use_broadcast = true,
} = {}) {
  const client_id = random_id("ime");
  const broker_urls = resolve_brokers(brokers);

  let current_room = "";
  let stopped = false;
  let seq = 0;
  let last_fp = "";
  let latest_state = null; // { before, waiting, after }
  let latest_json = "";

  // Deduplication state for display role
  let active_sender = "";
  let last_seq = 0;
  let last_ts = 0;

  // Throttle state for typer MQTT publish
  let last_mqtt_send = 0;
  let throttle_timer = null;

  let bc = null;
  const conns = new Map(); // url -> conn object

  function is_connected() {
    for (const c of conns.values()) if (c.live) return true;
    return false;
  }

  function emit_status() {
    on_status?.({
      active: !!current_room,
      room: current_room,
      connected: !!current_room && is_connected(),
    });
  }

  function topic_for(room) {
    return TOPIC_PREFIX + encodeURIComponent(room);
  }

  function handle_incoming(raw_json) {
    let msg;
    try {
      msg = JSON.parse(raw_json);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || msg.id === client_id) return;

    if (msg.t === "hello") {
      if (role === "typer" && latest_state) send_state(latest_state, true);
      return;
    }

    if (msg.t === "state" && role === "display") {
      const sender = typeof msg.id === "string" ? msg.id : "";
      const mseq = Number(msg.seq) || 0;
      const mts = Number(msg.ts) || 0;

      if (sender && sender === active_sender) {
        if (mseq <= last_seq) return;
        last_seq = mseq;
        last_ts = Math.max(last_ts, mts);
      } else {
        if (active_sender && mts < last_ts) return;
        active_sender = sender;
        last_seq = mseq;
        last_ts = mts;
      }

      on_state?.({
        before: String(msg.before ?? ""),
        waiting: String(msg.waiting ?? ""),
        after: String(msg.after ?? ""),
      });
    }
  }

  function publish_mqtt_now(json_str, retain) {
    if (!current_room || !json_str) return;
    const pkt = pkt_publish(topic_for(current_room), json_str, retain);
    for (const c of conns.values()) {
      if (c.live && c.ws?.readyState === 1) {
        try { c.ws.send(pkt); } catch {}
      }
    }
  }

  function flush_mqtt() {
    if (throttle_timer) {
      clearTimeout(throttle_timer);
      throttle_timer = null;
    }
    if (!latest_json || !current_room) return;
    last_mqtt_send = Date.now();
    publish_mqtt_now(latest_json, true);
  }

  function send_hello() {
    if (!current_room) return;
    const msg = JSON.stringify({ t: "hello", id: client_id, ts: Date.now() });
    try { bc?.postMessage(msg); } catch {}
    publish_mqtt_now(msg, false);
  }

  function send_state(state, force = false) {
    const before = String(state?.before ?? "");
    const waiting = String(state?.waiting ?? "");
    const after = String(state?.after ?? "");
    const fp = before + "\0" + waiting + "\0" + after;

    if (!force && fp === last_fp) return;
    last_fp = fp;
    latest_state = { before, waiting, after };

    if (!current_room) return;

    const json = JSON.stringify({
      t: "state",
      id: client_id,
      seq: ++seq,
      ts: Date.now(),
      before,
      waiting,
      after,
    });
    latest_json = json;

    try { bc?.postMessage(json); } catch {}

    const elapsed = Date.now() - last_mqtt_send;
    if (force || elapsed >= THROTTLE_MS) {
      flush_mqtt();
    } else if (!throttle_timer) {
      throttle_timer = setTimeout(flush_mqtt, THROTTLE_MS - elapsed);
    }
  }

  function cleanup_conn(c) {
    c.live = false;
    if (c.connect_timer) { clearTimeout(c.connect_timer); c.connect_timer = null; }
    if (c.ping_timer) { clearInterval(c.ping_timer); c.ping_timer = null; }
    if (c.reconnect_timer) { clearTimeout(c.reconnect_timer); c.reconnect_timer = null; }
    const ws = c.ws;
    c.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { if (ws.readyState === 0 || ws.readyState === 1) ws.close(); } catch {}
    }
  }

  function schedule_reconnect(c) {
    if (stopped || !current_room || c.reconnect_timer) return;
    const wait = c.backoff;
    c.backoff = Math.min(RECONNECT_MAX_MS, c.backoff * 2);
    c.reconnect_timer = setTimeout(() => {
      c.reconnect_timer = null;
      if (!stopped && current_room) connect_broker(c);
    }, wait);
  }

  function process_frame(c, pkt) {
    const type = pkt[0] >> 4;
    if (type === 2) {
      // CONNACK
      if (pkt.length >= 4 && pkt[3] === 0) {
        if (c.connect_timer) { clearTimeout(c.connect_timer); c.connect_timer = null; }
        c.live = true;
        c.backoff = RECONNECT_MIN_MS;
        emit_status();
        try { c.ws.send(pkt_subscribe(topic_for(current_room))); } catch {}
        c.ping_timer = setInterval(() => {
          if (c.live && c.ws?.readyState === 1) {
            try { c.ws.send(PKT_PINGREQ); } catch {}
          }
        }, PING_INTERVAL_MS);
      } else {
        cleanup_conn(c);
        schedule_reconnect(c);
        emit_status();
      }
    } else if (type === 9) {
      // SUBACK
      if (role === "display") {
        const msg = JSON.stringify({ t: "hello", id: client_id, ts: Date.now() });
        try { c.ws.send(pkt_publish(topic_for(current_room), msg, false)); } catch {}
      } else if (role === "typer" && latest_json) {
        try { c.ws.send(pkt_publish(topic_for(current_room), latest_json, true)); } catch {}
      }
    } else if (type === 3) {
      // PUBLISH
      const [, head_end] = decode_len(pkt, 1);
      if (head_end < 0 || head_end + 2 > pkt.length) return;
      const tlen = (pkt[head_end] << 8) | pkt[head_end + 1];
      let pos = head_end + 2 + tlen;
      const qos = (pkt[0] >> 1) & 3;
      if (qos > 0) pos += 2;
      if (pos > pkt.length) return;
      handle_incoming(dec.decode(pkt.subarray(pos)));
    }
  }

  function connect_broker(c) {
    if (stopped || !current_room || typeof WebSocket === "undefined") return;
    cleanup_conn(c);
    c.rx = new Uint8Array(0);

    let ws;
    try {
      ws = new WebSocket(c.url, "mqtt");
      ws.binaryType = "arraybuffer";
    } catch {
      schedule_reconnect(c);
      return;
    }
    c.ws = ws;

    c.connect_timer = setTimeout(() => {
      c.connect_timer = null;
      if (!c.live && c.ws === ws) {
        cleanup_conn(c);
        schedule_reconnect(c);
        emit_status();
      }
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (c.ws !== ws) return;
      try {
        ws.send(pkt_connect(random_id("k10")));
      } catch {
        cleanup_conn(c);
        schedule_reconnect(c);
      }
    };

    ws.onmessage = (ev) => {
      if (c.ws !== ws) return;
      const chunk = ev.data instanceof ArrayBuffer
        ? new Uint8Array(ev.data)
        : ArrayBuffer.isView(ev.data)
          ? new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength)
          : null;
      if (!chunk || !chunk.length) return;

      const merged = new Uint8Array(c.rx.length + chunk.length);
      merged.set(c.rx, 0);
      merged.set(chunk, c.rx.length);
      c.rx = merged;

      while (c.rx.length >= 2) {
        const [rem_len, head_end] = decode_len(c.rx, 1);
        if (rem_len < 0) break;
        const total = head_end + rem_len;
        if (c.rx.length < total) break;
        const pkt = c.rx.subarray(0, total);
        c.rx = c.rx.subarray(total);
        process_frame(c, pkt);
      }
    };

    const on_down = () => {
      if (c.ws !== ws) return;
      const was_live = c.live;
      cleanup_conn(c);
      if (was_live) emit_status();
      schedule_reconnect(c);
    };
    ws.onerror = on_down;
    ws.onclose = on_down;
  }

  function close_connections() {
    if (throttle_timer) {
      clearTimeout(throttle_timer);
      throttle_timer = null;
    }
    if (bc) {
      try { bc.close(); } catch {}
      bc = null;
    }
    for (const c of conns.values()) cleanup_conn(c);
    conns.clear();
  }

  function set_room(raw_room) {
    const next = normalize_room(raw_room);
    if (next === current_room && (next === "" || conns.size > 0 || bc)) return current_room;

    close_connections();
    current_room = next;
    active_sender = "";
    last_seq = 0;
    last_ts = 0;
    latest_json = "";

    if (!current_room) {
      emit_status();
      return "";
    }

    if (use_broadcast && typeof BroadcastChannel !== "undefined") {
      try {
        bc = new BroadcastChannel("10k-ime-sync:" + current_room);
        bc.onmessage = (ev) => {
          if (typeof ev.data === "string") handle_incoming(ev.data);
        };
        if (role === "display") {
          bc.postMessage(JSON.stringify({ t: "hello", id: client_id, ts: Date.now() }));
        }
      } catch {}
    }

    for (const url of broker_urls) {
      const c = {
        url,
        ws: null,
        rx: new Uint8Array(0),
        live: false,
        backoff: RECONNECT_MIN_MS,
        connect_timer: null,
        ping_timer: null,
        reconnect_timer: null,
      };
      conns.set(url, c);
      connect_broker(c);
    }

    if (role === "typer" && latest_state) send_state(latest_state, true);
    emit_status();
    return current_room;
  }

  function check_reconnect() {
    if (stopped || !current_room) return;
    for (const c of conns.values()) {
      if (!c.live && !c.ws && !c.reconnect_timer) {
        c.backoff = RECONNECT_MIN_MS;
        connect_broker(c);
      }
    }
  }

  const on_vis = () => {
    if (globalThis.document?.visibilityState === "visible") check_reconnect();
  };
  const on_online = () => check_reconnect();

  globalThis.document?.addEventListener?.("visibilitychange", on_vis);
  globalThis.addEventListener?.("online", on_online);

  function stop() {
    stopped = true;
    current_room = "";
    close_connections();
    globalThis.document?.removeEventListener?.("visibilitychange", on_vis);
    globalThis.removeEventListener?.("online", on_online);
    emit_status();
  }

  return {
    set_room,
    get_room: () => current_room,
    is_connected,
    send_state,
    request_state: send_hello,
    stop,
  };
}
