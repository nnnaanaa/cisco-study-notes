// コマンドを打って試す演習（<div class="cli-lab" data-lab="trunk"></div>）。
// 本物の IOS ではなく、演習で使うコマンドだけを解釈する小さなシミュレータ。
// 演習の中身（課題・最初の状態・相手の機器・答え合わせ）は、下の LABS に書く。
(function () {
  "use strict";

  const PORTS = 24;
  const VLAN_MAX = 4094;

  function esc(t) {
    return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  const pad = (s, n) => String(s).padEnd(n);

  // ---------------------------------------------------------------- インタフェース名
  // 内部では "Gi1/0/5"・"Gi0/0"・"Lo0"・"Po1" で持つ
  let openEsc = null; // 大きく表示している演習の Esc の処理
  let curSt = null; // いま入力を解釈している機器（GigabitEthernet が実在するかを確かめるのに使う）
  const IF_TYPES = [
    { full: "gigabitethernet", key: "Gi", long: "GigabitEthernet", min: 1, re: /^\d+\/\d+(\/\d+)?$/ },
    { full: "loopback", key: "Lo", long: "Loopback", min: 1, re: /^\d+$/, create: true },
    { full: "port-channel", key: "Po", long: "Port-channel", min: 2, re: /^\d+$/, create: true },
    { full: "tunnel", key: "Tu", long: "Tunnel", min: 2, re: /^\d+$/, create: true },
  ];
  function ifType(word) {
    const t = word.toLowerCase();
    return IF_TYPES.find((x) => t.length >= x.min && x.full.startsWith(t));
  }
  function parseIf(text) {
    const m = String(text).replace(/\s+/g, "").match(/^([a-z-]+?)(\d[\d/]*)$/i);
    if (!m) return null;
    const T = ifType(m[1]);
    if (!T || !T.re.test(m[2])) return null;
    const num = m[2].split("/").map(Number).join("/");
    if (T.key === "Po" && (+num < 1 || +num > 128)) return null;
    const k = T.key + num;
    if (!T.create && curSt && !curSt.ifs[k]) return null;
    return k;
  }
  const longIf = (k) => IF_TYPES.find((x) => k.startsWith(x.key)).long + k.slice(2);
  const ifNum = (k) => +k.split("/").pop().replace(/\D/g, "");
  function ifCmp(order) {
    return (a, b) => {
      const ta = order.indexOf(a.slice(0, 2)), tb = order.indexOf(b.slice(0, 2));
      if (ta !== tb) return ta - tb;
      const na = a.slice(2).split("/").map(Number), nb = b.slice(2).split("/").map(Number);
      for (let i = 0; i < Math.max(na.length, nb.length); i++) if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) - (nb[i] || 0);
      return 0;
    };
  }
  const ifSort = ifCmp(["Po", "Gi", "Lo"]);
  const ifSortRun = ifCmp(["Lo", "Tu", "Po", "Gi"]); // ルータの show running-config の順
  const ifSortBrief = ifCmp(["Gi", "Po", "Lo", "Tu"]); // show ip interface brief の順
  const isIfTypePrefix = (w) => !!ifType(w);

  // "Gi1/0/1 - 2, Gi1/0/5" のような範囲
  function parseRange(text) {
    const out = [];
    for (const part of text.split(",")) {
      const m = part.trim().match(/^(.*?)(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) return null;
      const first = parseIf(m[1] + m[2]);
      if (!first) return null;
      const last = m[3] ? +m[3] : +m[2];
      if (last < +m[2]) return null;
      for (let n = +m[2]; n <= last; n++) {
        const k = parseIf(m[1] + n);
        if (!k) return null;
        out.push(k);
      }
    }
    return out.length ? out : null;
  }

  // ---------------------------------------------------------------- VLAN の一覧
  function parseVlans(text) {
    if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(text)) return null;
    const out = new Set();
    for (const part of text.split(",")) {
      const [a, b] = part.split("-").map(Number);
      const end = b == null ? a : b;
      if (a < 1 || end > VLAN_MAX || end < a) return null;
      for (let v = a; v <= end; v++) out.add(v);
    }
    return [...out].sort((x, y) => x - y);
  }
  function fmtVlans(list) {
    if (list == null) return "1-4094";
    if (!list.length) return "none";
    const s = [...list].sort((a, b) => a - b), parts = [];
    for (let i = 0; i < s.length; i++) {
      let j = i;
      while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
      parts.push(j > i ? s[i] + "-" + s[j] : String(s[i]));
      i = j;
    }
    return parts.join(",");
  }
  const vlanName = (v) => "VLAN" + String(v).padStart(4, "0");

  // ---------------------------------------------------------------- 文法
  const ARGS = {
    vlan: { help: "<1-4094>", desc: "VLAN 番号", parse: (t) => (/^\d+$/.test(t) && +t >= 1 && +t <= VLAN_MAX ? +t : null) },
    vlans: { help: "WORD", desc: "VLAN の一覧（例: 10,20,30-32）", parse: parseVlans },
    if: { help: "<interface>", desc: "インタフェース（例: GigabitEthernet0/0、Loopback0、Port-channel1）", parse: parseIf },
    range: { help: "<range>", desc: "例: GigabitEthernet1/0/1 - 2", rest: true, parse: parseRange },
    word: { help: "WORD", desc: "名前", parse: (t) => (/^[\w.-]{1,32}$/.test(t) ? t : null) },
    line: { help: "LINE", desc: "説明の文字列", rest: true, parse: (t) => t },
    grp: { help: "<1-128>", desc: "チャネルグループの番号", parse: (t) => (/^\d+$/.test(t) && +t >= 1 && +t <= 128 ? +t : null) },
    prio: { help: "<0-61440>", desc: "ブリッジの優先度（4096 の倍数）", parse: (t) => (/^\d+$/.test(t) && +t <= 61440 ? +t : null) },
    ip: { help: "A.B.C.D", desc: "IP アドレス", parse: (t) => parseIp(t) },
    mask: { help: "A.B.C.D", desc: "サブネットマスク", parse: (t) => parseIp(t) },
    wild: { help: "A.B.C.D", desc: "ワイルドカードマスク（0 のビットを比べる）", parse: (t) => parseIp(t) },
    area: { help: "<0-4294967295>", desc: "エリア番号（A.B.C.D の形でもよい）", parse: (t) => (/^\d+$/.test(t) && +t <= 4294967295 ? String(+t) : parseIp(t)) },
    pid: { help: "<1-65535>", desc: "プロセス ID（このルータの中だけの番号）", parse: (t) => numIn(t, 1, 65535) },
    asn: { help: "<1-4294967295>", desc: "AS 番号", parse: (t) => numIn(t, 1, 4294967295) },
    cost: { help: "<1-65535>", desc: "コスト", parse: (t) => numIn(t, 1, 65535) },
    oprio: { help: "<0-255>", desc: "優先度（0 は DR・BDR にならない）", parse: (t) => numIn(t, 0, 255) },
    secs: { help: "<1-65535>", desc: "秒", parse: (t) => numIn(t, 1, 65535) },
    refbw: { help: "<1-4294967>", desc: "基準の帯域幅（Mbps）", parse: (t) => numIn(t, 1, 4294967) },
    stpcost: { help: "<1-200000000>", desc: "ポートのコスト（GigabitEthernet の既定は 4）", parse: (t) => numIn(t, 1, 200000000) },
    pprio: { help: "<0-240>", desc: "ポートの優先度（16 の倍数。既定 128）", parse: (t) => numIn(t, 0, 240) },
    rd: { help: "ASN:nn or IP-address:nn", desc: "ルート識別子（例: 65000:1）", parse: (t) => (/^(\d+|\d+\.\d+\.\d+\.\d+):\d+$/.test(t) ? t : null) },
    xacl: { help: "<100-199>", desc: "拡張アクセスリストの番号", parse: (t) => numIn(t, 100, 199) },
    aclref: { help: "WORD", desc: "アクセスリストの番号か名前", parse: (t) => (/^[\w-]{1,32}$/.test(t) ? t : null) },
    aseq: { help: "<1-2147483647>", desc: "行の番号（シーケンス番号）", parse: (t) => numIn(t, 1, 2147483647) },
    num: { help: "<0-99999>", desc: "数", parse: (t) => numIn(t, 0, 99999) },
    acl: { help: "<1-99>", desc: "標準アクセスリストの番号", parse: (t) => numIn(t, 1, 99) },
    hgrp: { help: "<0-255>", desc: "HSRP のグループ番号", parse: (t) => numIn(t, 0, 255) },
    hprio: { help: "<0-255>", desc: "優先度（既定 100、大きい方が Active）", parse: (t) => numIn(t, 0, 255) },
    easn: { help: "<1-65535>", desc: "AS 番号（隣のルータと同じにする）", parse: (t) => numIn(t, 1, 65535) },
    bwk: { help: "<1-10000000>", desc: "帯域幅（kbps）", parse: (t) => numIn(t, 1, 10000000) },
    dly: { help: "<1-16777215>", desc: "遅延（10 マイクロ秒単位）", parse: (t) => numIn(t, 1, 16777215) },
    tobj: { help: "<1-1000>", desc: "トラッキングの番号", parse: (t) => numIn(t, 1, 1000) },
    slaid: { help: "<1-2147483647>", desc: "IP SLA の番号", parse: (t) => numIn(t, 1, 2147483647) },
    ad: { help: "<1-255>", desc: "AD（大きくすると予備の経路になる。浮動静的経路）", parse: (t) => numIn(t, 1, 255) },
    elabel: { help: "LINE", desc: "アクションのラベル（文字として並べる。1.0、2.0 のように書く）", parse: (t) => (/^[\w.]{1,16}$/.test(t) ? t : null) },
    qline: { help: "LINE", desc: "文字列（\"…\" で囲む）", rest: true, parse: (t) => { const m = t.match(/^"(.*)"$/); const v = m ? m[1] : t; return v.length ? v : null; } },
    msess: { help: "<1-66>", desc: "SPAN のセッション番号", parse: (t) => numIn(t, 1, 66) },
    sev: { help: "<0-7>", desc: "重大度（0〜7、または warnings などの名前。この値より重大なものも含む）", parse: (t) => sevArg(t) },
    bps: { help: "<8000-10000000000>", desc: "レート（bps）", parse: (t) => numIn(t, 8000, 10000000000) },
    kbps: { help: "<8-10000000>", desc: "帯域（kbps）", parse: (t) => numIn(t, 8, 10000000) },
    pct: { help: "<1-100>", desc: "インタフェースの帯域に対する割合（%）", parse: (t) => numIn(t, 1, 100) },
    dscp: { help: "<0-63>", desc: "DSCP の値（ef・af31・cs5 などの名前でもよい）", parse: (t) => dscpVal(t) },
    dscpl: { help: "<0-63>", desc: "DSCP の値（ef・af31 などの名前でもよい。空白で区切って8つまで）", rest: true, parse: (t) => { const xs = t.trim().split(/\s+/).map(dscpVal); return xs.length <= 8 && xs.every((x) => x != null) ? xs : null; } },
  };
  function numIn(t, lo, hi) {
    return /^\d+$/.test(t) && +t >= lo && +t <= hi ? +t : null;
  }

  const KW = {
    enable: "特権 EXEC モードに入る", disable: "ユーザ EXEC モードに戻る", exit: "1つ上のモードに戻る", end: "特権 EXEC モードに戻る",
    configure: "設定モードに入る", terminal: "端末から設定する", show: "状態を表示する", do: "設定モードから EXEC のコマンドを実行する",
    write: "設定を保存する", memory: "NVRAM に保存する", copy: "設定をコピーする", "running-config": "いま動いている設定",
    "startup-config": "起動時に読む設定", interfaces: "インタフェースの状態", interface: "インタフェースを選ぶ", range: "複数のインタフェースをまとめて選ぶ",
    trunk: "トランク", switchport: "スイッチのポートの設定", vlan: "VLAN", brief: "一覧で表示", etherchannel: "EtherChannel の状態",
    summary: "要約を表示", "spanning-tree": "STP", hostname: "機器の名前を付ける", name: "名前（VLAN・ACL など）", no: "設定を取り消す",
    mode: "モード", access: "アクセスポート", dynamic: "DTP で相手と決める", auto: "相手に誘われたらトランクになる",
    desirable: "自分からトランクに誘う", encapsulation: "トランクのカプセル化", dot1q: "IEEE 802.1Q", negotiate: "相手と決める",
    native: "ネイティブ VLAN", allowed: "トランクで運ぶ VLAN", add: "一覧に足す", remove: "一覧から外す", except: "指定した VLAN 以外",
    all: "すべての VLAN", none: "なし（トランクなら、どの VLAN も運ばない）", nonegotiate: "DTP を止める", "channel-group": "EtherChannel に入れる",
    active: "LACP で自分から誘う", passive: "LACP で誘われたら応じる", on: "ネゴシエーションせずに束ねる", shutdown: "ポートを止める",
    description: "説明を付ける", portfast: "すぐ転送を始める（PC 向け）", bpduguard: "BPDU を受けたら止める", priority: "優先度（QoS では優先キュー）",
    root: "ルートブリッジにする", primary: "ルートにする（24576）", secondary: "予備のルートにする（28672）",
    pvst: "PVST+", "rapid-pvst": "Rapid PVST+", mst: "MST",
    ip: "IP の設定・状態", address: "IP アドレス", ospf: "OSPF", bgp: "BGP", route: "ルーティングテーブル", protocols: "ルーティングプロトコルの状態",
    neighbor: "ネイバー（隣のルータ）", area: "エリア", network: "経路として扱うネットワーク", "router-id": "ルータ ID", router: "ルーティングプロトコルを動かす",
    "passive-interface": "hello を送らない（ネイバーを作らない）", default: "すべてのインタフェース", "auto-cost": "コストの計算方法",
    "reference-bandwidth": "コストの基準の帯域幅", cost: "コスト", "hello-interval": "hello の間隔", "dead-interval": "ダウンと判断するまでの時間",
    "point-to-point": "1対1（DR・BDR を選ばない）", broadcast: "ブロードキャスト（DR・BDR を選ぶ）", "remote-as": "相手の AS 番号", mask: "サブネットマスク",
    clear: "リセットする", process: "プロセス", ping: "疎通を確かめる", connected: "直結の経路",
    "port-priority": "ポートの優先度（隣のスイッチのルートポートの選び方に効く）", guard: "ガード（ルートガードなど）", errdisable: "err-disabled の設定",
    recovery: "err-disabled から自動で戻す", cause: "原因", "err-disabled": "err-disabled のポートだけ", inconsistentports: "不整合で止めているポート",
    "access-group": "インタフェースにアクセスリストを付ける", "access-class": "VTY にアクセスリストを付ける", line: "コンソール・VTY の設定", vty: "リモートログイン（Telnet・SSH）",
    console: "コンソール", transport: "使えるプロトコル", input: "入ってくる接続", ssh: "SSH", telnet: "Telnet", login: "ログインの方法", local: "ローカルのユーザで認証",
    password: "パスワード", secret: "パスワード（ハッシュで保存）", username: "ユーザ", privilege: "権限のレベル", "domain-name": "ドメイン名", domain: "ドメイン",
    crypto: "暗号", key: "鍵", generate: "作る", rsa: "RSA の鍵", modulus: "鍵の長さ（ビット）", service: "サービスの設定", "password-encryption": "パスワードを見えにくくする（type 7）",
    aaa: "AAA", "new-model": "AAA を使い始める", standard: "標準 ACL（送信元だけを見る）", extended: "拡張 ACL（宛先・プロトコル・ポートも見る）", remark: "メモ",
    "exec-timeout": "操作がないと切る時間", in: "入ってくるとき", out: "出ていくとき",
    vrf: "VRF（ルーティングテーブルを分ける）", definition: "VRF を作る", forwarding: "インタフェースを VRF に入れる", rd: "VRF を見分ける番号（ルート識別子）",
    "address-family": "使うプロトコル", ipv4: "IPv4", "exit-address-family": "address-family を抜ける", tunnel: "トンネルの設定", destination: "トンネルの相手の外側のアドレス",
    gre: "GRE", mtu: "MTU", tcp: "TCP", "adjust-mss": "TCP の MSS を書き換える", protection: "トンネルを暗号化する", ipsec: "IPsec", profile: "プロファイル", static: "静的経路",
    standby: "HSRP", preempt: "優先度が高ければ Active を奪う", version: "バージョン", nat: "NAT", inside: "内側（LAN 側）", outside: "外側（インターネット側）",
    source: "送信元のアドレスを変換", list: "アクセスリストで変換する相手を選ぶ", pool: "変換に使うアドレスの範囲", overload: "ポート番号で多重化する（PAT）",
    static: "1対1で固定して変換", netmask: "マスク", "access-list": "アクセスリスト", "access-lists": "アクセスリストの一覧", permit: "許可", deny: "拒否",
    eigrp: "EIGRP", neighbors: "ネイバーの一覧", topology: "トポロジテーブル（サクセサと FS）", "all-links": "FS にならない経路も出す", "auto-summary": "クラスフルの境界で自動集約する",
    bandwidth: "帯域幅（QoS では最低限保証する帯域）", delay: "遅延（EIGRP のメトリックに効く）", track: "トラッキング（見張る対象）", decrement: "対象が落ちたら優先度をいくつ下げるか", "line-protocol": "インタフェースの line protocol の状態",
    "class-map": "通信の種類を分ける条件", "policy-map": "種類ごとの扱い", "match-all": "条件をすべて満たすとき", "match-any": "どれか1つでも満たすとき", match: "分ける条件",
    dscp: "DSCP の値", class: "クラス（種類）を選ぶ", police: "レートを超えた分を捨てる・書き換える（ポリシング）", cir: "認めるレート", "conform-action": "レート以内のときの扱い", "exceed-action": "レートを超えたときの扱い",
    transmit: "そのまま送る", drop: "捨てる", set: "値を書き換える（マーキング）", percent: "割合で指定", remaining: "優先キューの残りに対する割合", "fair-queue": "フローごとに公平に送る（WFQ）",
    "control-plane": "ルータの CPU に向かう通信の入口", "service-policy": "ポリシーを付ける", output: "出ていく向き",
    event: "EEM のイベント（きっかけ）", manager: "EEM", applet: "アプレット（EEM の動きをまとめたもの）", action: "イベントのときにすること", pattern: "一致させるログの文字（正規表現）",
    syslog: "syslog", msg: "ログに出す文字", cli: "CLI のコマンド", command: "コマンド", run: "手動で動かす（event none のアプレット）", policy: "ポリシー", registered: "登録されているもの",
    history: "履歴", events: "イベント",
    sla: "IP SLA（通信の品質を測る）", "icmp-echo": "ping で測る", "source-interface": "送信元のインタフェース", frequency: "測る間隔（秒）", schedule: "測る時間を決める",
    life: "測り続ける期間", forever: "ずっと", "start-time": "測り始める時刻", now: "いますぐ", reachability: "届くかどうかを見る", state: "結果の状態を見る",
    logging: "ログ（syslog）", trap: "サーバに送るログの重大度", buffered: "機器のメモリに残すログ", timestamps: "ログの時刻の付け方", log: "ログ", datetime: "日付と時刻", msec: "ミリ秒まで", uptime: "起動してからの時間",
    "snmp-server": "SNMP", community: "コミュニティ（v1・v2c の合い言葉）", ro: "読み取りだけ", rw: "読み書き", group: "グループ（v3）", user: "ユーザ（v3）", v3: "SNMPv3",
    noauth: "認証も暗号化もしない", auth: "認証する", priv: "認証と暗号化", sha: "SHA で認証", md5: "MD5 で認証（古い）", aes: "AES で暗号化", des: "DES で暗号化（古い）", "3des": "3DES で暗号化",
    location: "設置場所", contact: "連絡先", traps: "通知（トラップ）", monitor: "SPAN（ポートの通信をコピーする）", session: "セッション", rx: "受信だけ", tx: "送信だけ", both: "送受信の両方",
    host: "1台だけ（logging・snmp-server ではサーバ）", any: "すべて", ntp: "NTP", server: "サーバ", associations: "時刻を合わせる相手の一覧", status: "同期の状態", translations: "変換の表", statistics: "統計",
  };
  // EtherChannel の desirable / auto は PAgP の意味になる
  const KW_CHANNEL = { desirable: "PAgP で自分から誘う", auto: "PAgP で誘われたら応じる", on: "ネゴシエーションせずに束ねる" };

  // "switchport mode (access|trunk)" のような書き方を、1本ずつの並びに展開する
  function expand(spec) {
    const m = spec.match(/\(([^()]*)\)/);
    if (!m) return [spec];
    return m[1].split("|").flatMap((alt) => expand(spec.replace(m[0], alt)));
  }
  const SW_ONLY = /^(no )?(switchport|channel-group|spanning-tree|vlan|name|errdisable)\b|^show (interfaces trunk|interfaces status|interfaces <if> switchport|vlan|etherchannel|spanning-tree)/;
  function compile(defs, dev) {
    const out = {};
    defs.forEach(([modes, spec, run, only]) => {
      const d = only || (SW_ONLY.test(spec) || modes === "vlan" ? "sw" : null);
      if (d && d !== dev) return;
      expand(spec).forEach((s) => {
        const toks = s.split(" ").map((w) => (w[0] === "<" ? { arg: w.slice(1, -1) } : { kw: w }));
        modes.split(" ").forEach((m) => (out[m] = out[m] || []).push({ toks, run, ctx: s }));
      });
    });
    return out;
  }

  function tokenize(line) {
    const toks = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(line))) toks.push({ t: m[0], off: m.index });
    // "int g 1/0/1" のように種類と番号の間に空白があるときは、1つにまとめる
    for (let i = 0; i + 1 < toks.length; i++) {
      if (/^[a-z-]+$/i.test(toks[i].t) && isIfTypePrefix(toks[i].t) && /^\d/.test(toks[i + 1].t)) {
        toks[i].t += toks[i + 1].t;
        toks.splice(i + 1, 1);
      }
    }
    return toks;
  }

  // 入力の単語を順に当てはめ、まだ候補に残っている並びを返す
  function walk(tokens, cmds) {
    let alive = cmds.map((c) => ({ c, k: 0, args: [], done: false }));
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i].t, tl = t.toLowerCase();
      const live = alive.filter((e) => !e.done && e.k < e.c.toks.length);
      const kws = new Set();
      let exact = false;
      live.forEach((e) => {
        const pt = e.c.toks[e.k];
        if (pt.kw && pt.kw.startsWith(tl)) { kws.add(pt.kw); if (pt.kw === tl) exact = true; }
      });
      if (!exact && kws.size > 1) return { error: "ambiguous", at: i };
      const next = [];
      live.forEach((e) => {
        const pt = e.c.toks[e.k];
        if (pt.kw) {
          if (exact ? pt.kw === tl : pt.kw.startsWith(tl)) next.push({ ...e, k: e.k + 1 });
          return;
        }
        const A = ARGS[pt.arg];
        if (A.rest) {
          const v = A.parse(tokens.slice(i).map((x) => x.t).join(" "));
          if (v != null) next.push({ ...e, k: e.k + 1, args: [...e.args, v], done: true });
        } else {
          const v = A.parse(t);
          if (v != null) next.push({ ...e, k: e.k + 1, args: [...e.args, v] });
        }
      });
      if (!next.length) return { error: "invalid", at: i };
      const finished = next.filter((e) => e.done);
      if (finished.length) return { alive: finished, consumedAll: true };
      alive = next;
    }
    return { alive };
  }
  function matchCmd(tokens, cmds) {
    const w = walk(tokens, cmds);
    if (w.error) return w;
    const full = w.alive.filter((e) => e.k === e.c.toks.length);
    if (full.length) return { ok: true, cmd: full[0].c, args: full[0].args };
    return { error: "incomplete" };
  }

  // ---------------------------------------------------------------- スイッチの状態
  function newIf() {
    return { mode: null, access: 1, native: 1, allowed: null, nonego: false, encap: null, group: null, gmode: null, shut: false, desc: "", portfast: false, bpduguard: null,
      stpCost: null, stpVlanCost: {}, stpPrio: null, stpVlanPrio: {}, guard: null, errdis: null,
      ip: null, ospfPid: null, ospfArea: null, ospfCost: null, ospfPrio: null, ospfNet: null, hello: null, dead: null,
      standby: {}, hsrpVersion: null, nat: null, aclIn: null, aclOut: null,
      vrf: null, tun: null, recur: false, ipMtu: null, mss: null, bw: null, dly: null, spIn: null, spOut: null };
  }
  const L2KEYS = ["mode", "access", "native", "allowed", "nonego", "encap"];
  function copyL2(from, to) {
    L2KEYS.forEach((k) => (to[k] = Array.isArray(from[k]) ? [...from[k]] : from[k]));
  }
  function sameL2(a, b) {
    return L2KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
  }

  function newState(lab, name) {
    const def = name ? lab.devices[name] : lab;
    const router = (def.device || lab.device) === "router";
    const st = {
      dev: router ? "rt" : "sw",
      host: name || lab.host || (router ? "R1" : "SW1"),
      mode: "user",
      ctx: null,
      vlans: new Map([[1, "default"]]),
      ifs: {},
      stp: { mode: "pvst", prio: {} },
      mac: def.mac || "00a1.0000.0300",
      baseLinks: def.links || {}, // 固定の隣（PC・ISP・サーバなど）
      baseBridges: def.bridges || {},
      links: Object.assign({}, def.links || {}),
      bridges: Object.assign({}, def.bridges || {}),
      warned: new Set(),
      ospf: null, bgp: null, routeTimes: {}, adjUp: new Set(), bgpUp: new Set(), pending: null,
      acls: {}, natStatic: [], natDynamic: [], pools: {}, ntp: [], hsrpMem: {}, ntpServers: def.ntpServers || {}, natDest: def.natDest || null, flows: def.flows || null,
      statics: [], vrfs: {},
      eigrp: null, eigrpUp: new Set(), tracks: {}, cmaps: {}, pmaps: {}, cpPolicy: null,
      applets: {}, eemHist: [], eemSaid: [], ifState: {},
      slas: {}, logHosts: [], logTrap: null, logBuf: null, logSrc: null, tsLog: null, snmpComms: {}, snmpGroups: {}, snmpUsers: {}, snmpHosts: [], snmpLoc: null, snmpContact: null, snmpTraps: false, mon: {},
      xacls: {}, users: {}, domain: null, rsaBits: null, sshVer: null, pwEncrypt: false, enableSecret: null, aaa: false,
      lines: { vty: { transport: null, login: null, password: null, acl: null }, con: { transport: null, login: null, password: null, acl: null } },
    };
    if (router) {
      // ルータのポートは、最初は shutdown（IOS と同じ）
      (def.ports || ["Gi0/0", "Gi0/1", "Gi0/2"]).forEach((k) => { st.ifs[k] = newIf(); st.ifs[k].shut = true; });
    } else {
      for (let i = 1; i <= PORTS; i++) st.ifs["Gi1/0/" + i] = newIf();
    }
    if (def.setup) def.setup(st);
    return st;
  }

  const adminMode = (ifc) => ifc.mode || "dynamic auto";
  const isProto = (m) => (m === "active" || m === "passive" ? "LACP" : m === "desirable" || m === "auto" ? "PAgP" : "-");

  function linkUp(st, k) {
    if (k.startsWith("Lo")) return !!st.ifs[k] && !st.ifs[k].shut;
    if (k.startsWith("Tu")) return tunnelUp(st, k);
    if (k.startsWith("Po")) return membersOf(st, k).some((m) => memberFlag(st, m) === "P");
    return !!st.links[k] && !st.ifs[k].shut && !st.ifs[k].errdis;
  }
  function membersOf(st, po) {
    const g = +po.slice(2);
    return Object.keys(st.ifs).filter((k) => k.startsWith("Gi") && st.ifs[k].group === g).sort(ifSort);
  }
  // メンバーのポートの状態（P: 束に入っている、I: 単独、s: 設定の不一致で外された、D: ダウン）
  function memberFlag(st, k) {
    const ifc = st.ifs[k], link = st.links[k];
    if (!link || ifc.shut) return "D";
    const me = ifc.gmode, peer = link.chan || null;
    let ok;
    if (me === "on") ok = true;
    else if (me === "active" || me === "passive") ok = (peer === "active" || peer === "passive") && (me === "active" || peer === "active");
    else ok = (peer === "desirable" || peer === "auto") && (me === "desirable" || peer === "desirable");
    if (!ok) return "I";
    const po = st.ifs["Po" + ifc.group];
    if (po && !sameL2(ifc, po)) return "s";
    return "P";
  }
  // 画面に出すときのポート（束に入ったポートは Port-channel にまとめる）
  function logicalPorts(st) {
    const out = new Set();
    Object.keys(st.links).sort(ifSort).forEach((k) => {
      const ifc = st.ifs[k];
      if (ifc.group && memberFlag(st, k) === "P") out.add("Po" + ifc.group);
      else out.add(k);
    });
    return [...out];
  }
  function peerLink(st, k) {
    if (k.startsWith("Gi")) return st.links[k];
    const m = membersOf(st, k).find((x) => memberFlag(st, x) === "P");
    return m ? st.links[m] : null;
  }
  // DTP の結果、トランクとして動いているか
  function opTrunk(st, k) {
    const ifc = st.ifs[k];
    if (!ifc || !linkUp(st, k)) return false;
    const link = peerLink(st, k);
    if (!link) return false;
    const me = adminMode(ifc), peer = link.mode || "dynamic auto", peerSends = peer === "trunk" ? !link.nonego : peer === "dynamic desirable";
    if (me === "trunk") return true;
    if (me === "access") return false;
    if (me === "dynamic desirable") return peer === "dynamic desirable" || peer === "dynamic auto" || (peer === "trunk" && !link.nonego);
    return peerSends; // dynamic auto
  }
  const allowedHas = (ifc, v) => ifc.allowed == null || ifc.allowed.includes(v);

  // ---------------------------------------------------------------- STP
  const myPrio = (st, v) => (st.stp.prio[v] != null ? st.stp.prio[v] : 32768);
  function peerPrio(st, name, v) {
    const b = st.bridges[name] || {};
    return b.prio && b.prio[v] != null ? b.prio[v] : 32768;
  }
  function cmpBid(a, b) {
    return a.p - b.p || (a.mac < b.mac ? -1 : a.mac > b.mac ? 1 : 0);
  }
  // ポートのコスト（VLAN ごとの設定 → インタフェースの設定 → 既定）と優先度
  const portCost = (ifc, k, v) => (ifc.stpVlanCost && ifc.stpVlanCost[v]) || ifc.stpCost || (k.startsWith("Po") ? 3 : 4);
  const portPrio = (ifc, v) => (ifc.stpVlanPrio && ifc.stpVlanPrio[v] != null ? ifc.stpVlanPrio[v] : ifc.stpPrio != null ? ifc.stpPrio : 128);
  const portfastOn = (st, k) => { const c = st.ifs[k]; return !!c.portfast || (!!st.stp.portfastDefault && adminMode(c) === "access"); };
  const isEdge = (st, k) => portfastOn(st, k) && !opTrunk(st, k);
  const bpduguardOn = (st, k) => { const c = st.ifs[k]; return c.bpduguard === true || (c.bpduguard == null && !!st.stp.bpduguardDefault && portfastOn(st, k)); };
  // 隣のスイッチが「ルートまでこのコストで行ける」と知らせてくる値
  function advCost(st, nb, root, v) {
    if (nb.name === root.name) return 0;
    const b = st.bridges[nb.name] || {};
    if (b.costToV && b.costToV[v]) return b.costToV[v][root.name] != null ? b.costToV[v][root.name] : Infinity;
    return b.costTo && b.costTo[root.name] != null ? b.costTo[root.name] : 4;
  }
  const bidOf = (st, v) => {
    const mst = st.stp.mode === "mst", base = mst ? 32768 : myPrio(st, v);
    return { name: st.host, p: base + (mst ? 0 : v), base, mac: st.mac };
  };
  // ルートの情報の比べ方: ルートのブリッジ ID → ルートまでのコスト → 送ってきたスイッチのブリッジ ID → ポート番号
  function betterInfo(a, b) {
    const r = cmpBid(a.root, b.root);
    if (r) return r < 0;
    if (a.cost !== b.cost) return a.cost < b.cost;
    const n = cmpBid(a.from, b.from);
    if (n) return n < 0;
    return a.port < b.port;
  }
  function stpVlan(st, v) {
    const mst = st.stp.mode === "mst", ext = mst ? 0 : v;
    const me = bidOf(st, v);
    const ports = [];
    logicalPorts(st).forEach((k) => {
      if (!linkUp(st, k)) return;
      const ifc = st.ifs[k], link = peerLink(st, k);
      const trunk = opTrunk(st, k);
      const carries = trunk ? allowedHas(ifc, v) && st.vlans.has(v) : (ifc.access || 1) === v;
      if (!carries) return;
      let nb = null;
      if (link.peer && st.bridges[link.peer]) {
        const b = st.bridges[link.peer];
        const nbase = mst ? 32768 : peerPrio(st, link.peer, v);
        nb = { name: link.peer, p: nbase + ext, base: nbase, mac: b.mac };
        // 隣が知らせてくる「ルートとそこまでのコスト」（演習の機器ならワールドで計算した値、固定の機器なら自分がルート）
        nb.adv = (b.advV && b.advV[v]) || { root: nb, cost: 0 };
      }
      ports.push({ k, nb, cost: portCost(ifc, k, v), prio: portPrio(ifc, v), edge: isEdge(st, k), guard: ifc.guard === "root" });
    });
    if (!ports.length) return null;
    const offer = (p) => ({ root: p.nb.adv.root, cost: p.nb.adv.cost + p.cost, from: p.nb, port: ifNum(p.k) });
    // ルートポート: 受け取った情報のうちいちばんよいもの（ルートガードのポートの情報は受け付けない）
    let best = { root: me, cost: 0, from: me, port: -1 }, rootPort = null;
    ports.forEach((p) => {
      if (!p.nb || p.guard) return;
      const o = offer(p);
      if (betterInfo(o, best)) { best = o; rootPort = p; }
    });
    const isRoot = !rootPort;
    const root = best.root, rootCost = best.cost;
    if (rootPort) rootPort.total = rootCost;
    const mine = { root, cost: rootCost, from: me, port: 0 };
    ports.forEach((p) => {
      // ルートガード: もっとよいルートの情報が来たら、そのポートを止める
      if (p.guard && p.nb && betterInfo(offer(p), best)) { p.role = "Desg"; p.sts = "BKN*"; p.inc = "ROOT_Inc"; return; }
      if (!p.nb) { p.role = "Desg"; p.sts = "FWD"; return; }
      if (p === rootPort) { p.role = "Root"; p.sts = "FWD"; return; }
      // 指定ポート: このリンクで、自分の情報（ルート・コスト・ブリッジ ID）が隣の情報よりよければ
      const his = { root: p.nb.adv.root, cost: p.nb.adv.cost, from: p.nb, port: 0 };
      if (betterInfo(mine, his)) { p.role = "Desg"; p.sts = "FWD"; }
      else { p.role = "Altn"; p.sts = "BLK"; }
    });
    return { me, root, isRoot, rootPort, rootCost, ports, ext };
  }
  function rootPrimary(st, v, secondary) {
    if (secondary) return 28672;
    let rootP = Infinity;
    Object.keys(st.bridges).forEach((n) => (rootP = Math.min(rootP, peerPrio(st, n, v))));
    if (rootP > 24576) return 24576;
    return Math.max(0, rootP - 4096);
  }

  // ---------------------------------------------------------------- show の出力
  function vlanLabel(st, v) {
    if (v === 1) return "1 (default)";
    return v + " (" + (st.vlans.has(v) ? st.vlans.get(v) : "Inactive") + ")";
  }

  function showIfTrunk(st) {
    const tr = logicalPorts(st).filter((k) => opTrunk(st, k));
    if (!tr.length) return [];
    const modeName = (ifc) => ({ trunk: "on", "dynamic desirable": "desirable", "dynamic auto": "auto" }[adminMode(ifc)]);
    const out = ["", "Port        Mode             Encapsulation  Status        Native vlan"];
    tr.forEach((k) => out.push(pad(k, 12) + pad(modeName(st.ifs[k]), 17) + pad("802.1q", 15) + pad("trunking", 14) + st.ifs[k].native));
    out.push("", "Port        Vlans allowed on trunk");
    tr.forEach((k) => out.push(pad(k, 12) + fmtVlans(st.ifs[k].allowed)));
    out.push("", "Port        Vlans allowed and active in management domain");
    const active = (k) => [...st.vlans.keys()].filter((v) => allowedHas(st.ifs[k], v));
    tr.forEach((k) => out.push(pad(k, 12) + fmtVlans(active(k))));
    out.push("", "Port        Vlans in spanning tree forwarding state and not pruned");
    tr.forEach((k) => {
      const fwd = active(k).filter((v) => {
        const s = stpVlan(st, v);
        const p = s && s.ports.find((x) => x.k === k);
        return p && p.sts === "FWD";
      });
      out.push(pad(k, 12) + fmtVlans(fwd));
    });
    return out;
  }

  function showSwitchport(st, k) {
    const ifc = st.ifs[k];
    if (!ifc) return ["% Interface " + longIf(k) + " does not exist"];
    const trunk = opTrunk(st, k);
    const am = adminMode(ifc);
    const bundled = k.startsWith("Gi") && ifc.group && memberFlag(st, k) === "P";
    let om = !linkUp(st, k) ? "down" : trunk ? "trunk" : "static access";
    if (bundled) om = (opTrunk(st, "Po" + ifc.group) ? "trunk" : "static access") + " (member of bundle Po" + ifc.group + ")";
    return [
      "Name: " + k,
      "Switchport: Enabled",
      "Administrative Mode: " + (am === "access" ? "static access" : am),
      "Operational Mode: " + om,
      "Administrative Trunking Encapsulation: " + (ifc.encap === "negotiate" ? "negotiate" : "dot1q"),
      "Operational Trunking Encapsulation: " + (trunk ? "dot1q" : "native"),
      "Negotiation of Trunking: " + (ifc.nonego || am === "access" ? "Off" : "On"),
      "Access Mode VLAN: " + vlanLabel(st, ifc.access),
      "Trunking Native Mode VLAN: " + vlanLabel(st, ifc.native),
      "Administrative Native VLAN tagging: enabled",
      "Voice VLAN: none",
      "Administrative private-vlan host-association: none",
      "Operational private-vlan: none",
      "Trunking VLANs Enabled: " + (ifc.allowed == null ? "ALL" : fmtVlans(ifc.allowed).toUpperCase()),
      "Pruning VLANs Enabled: 2-1001",
      "Capture Mode Disabled",
      "Capture VLANs Allowed: ALL",
    ];
  }

  function showVlanBrief(st) {
    const out = ["", "VLAN Name                             Status    Ports", "---- -------------------------------- --------- -------------------------------"];
    const portsOf = (v) => {
      const list = [];
      Object.keys(st.ifs).sort(ifSort).forEach((k) => {
        const ifc = st.ifs[k];
        if (k.startsWith("Gi") && ifc.group && memberFlag(st, k) === "P") return;
        if (k.startsWith("Po") && !linkUp(st, k)) return;
        if (opTrunk(st, k)) return;
        if ((ifc.access || 1) === v) list.push(k);
      });
      return list;
    };
    const vlans = [...st.vlans.keys()].sort((a, b) => a - b);
    vlans.forEach((v) => {
      const ports = portsOf(v);
      const head = pad(v, 5) + pad(st.vlans.get(v), 33) + pad("active", 10);
      if (!ports.length) { out.push(head.trimEnd()); return; }
      for (let i = 0; i < ports.length; i += 3) {
        out.push((i === 0 ? head : " ".repeat(48)) + ports.slice(i, i + 3).join(", "));
      }
    });
    [["1002", "fddi-default"], ["1003", "token-ring-default"], ["1004", "fddinet-default"], ["1005", "trnet-default"]].forEach(([v, n]) =>
      out.push(pad(v, 5) + pad(n, 33) + "act/unsup"));
    return out;
  }

  function showEtherchannel(st) {
    const pos = Object.keys(st.ifs).filter((k) => k.startsWith("Po")).sort(ifSort);
    const out = [
      "Flags:  D - down        P - bundled in port-channel",
      "        I - stand-alone s - suspended",
      "        H - Hot-standby (LACP only)",
      "        R - Layer3      S - Layer2",
      "        U - in use      f - failed to allocate aggregator",
      "",
      "Number of channel-groups in use: " + pos.length,
      "Number of aggregators:           " + pos.length,
      "",
      "Group  Port-channel  Protocol    Ports",
      "------+-------------+-----------+-----------------------------------------------",
    ];
    pos.forEach((po) => {
      const mem = membersOf(st, po);
      const proto = mem.length ? isProto(st.ifs[mem[0]].gmode) : "-";
      const flag = "(S" + (linkUp(st, po) ? "U" : "D") + ")";
      out.push(pad(po.slice(2), 7) + pad(po + flag, 16) + pad(proto, 10) + mem.map((m) => m + "(" + memberFlag(st, m) + ")").join("  "));
    });
    return out;
  }

  function stpBlock(st, v) {
    const s = stpVlan(st, v);
    if (!s) return null;
    const proto = st.stp.mode === "rapid-pvst" ? "rstp" : st.stp.mode === "mst" ? "mstp" : "ieee";
    const timers = "             Hello Time   2 sec  Max Age 20 sec  Forward Delay 15 sec";
    const out = [st.stp.mode === "mst" ? "MST0" : "VLAN" + String(v).padStart(4, "0"), "  Spanning tree enabled protocol " + proto];
    out.push("  Root ID    Priority    " + s.root.p, "             Address     " + s.root.mac);
    if (s.isRoot) out.push("             This bridge is the root");
    else out.push("             Cost        " + s.rootCost, "             Port        " + ifNum(s.rootPort.k) + " (" + longIf(s.rootPort.k) + ")");
    out.push(timers, "");
    out.push("  Bridge ID  Priority    " + s.me.p + "  (priority " + s.me.base + " sys-id-ext " + s.ext + ")", "             Address     " + s.me.mac, timers, "             Aging Time  300 sec", "");
    out.push("Interface           Role Sts Cost      Prio.Nbr Type", "------------------- ---- --- --------- -------- --------------------------------");
    s.ports.forEach((p) => out.push(pad(p.k, 20) + p.role + " " + pad(p.sts, 4) + pad(p.cost, 10) + pad(p.prio + "." + (p.k.startsWith("Po") ? 64 + ifNum(p.k) : ifNum(p.k)), 9) + "P2p" + (p.edge ? " Edge" : "") + (p.inc ? " *" + p.inc : "")));
    return out;
  }
  function showStp(st, v) {
    if (v != null) {
      const b = stpBlock(st, v);
      return b ? [""].concat(b) : ["Spanning tree instance(s) for vlan " + v + " does not exist."];
    }
    const vlans = st.stp.mode === "mst" ? [1] : [...st.vlans.keys()].sort((a, b) => a - b);
    const out = [];
    vlans.forEach((x) => {
      const b = stpBlock(st, x);
      if (b) out.push("", ...b);
    });
    return out.length ? out : ["No spanning tree instance exists."];
  }

  const ifSortStatus = ifCmp(["Gi", "Po"]);
  function showIfStatus(st, onlyErr) {
    const ks = Object.keys(st.ifs).filter((k) => !k.startsWith("Lo")).sort(ifSortStatus);
    if (onlyErr) {
      const out = ["", "Port         Name               Status       Reason               Err-disabled Vlans"];
      ks.filter((k) => st.ifs[k].errdis).forEach((k) => out.push(pad(k, 32) + pad("err-disabled", 13) + st.ifs[k].errdis));
      return out;
    }
    const out = ["", "Port         Name               Status       Vlan       Duplex  Speed Type"];
    ks.forEach((k) => {
      const c = st.ifs[k], up = linkUp(st, k);
      const status = c.errdis ? "err-disabled" : c.shut ? "disabled" : isMonDst(st, k) ? "monitoring" : up ? "connected" : "notconnect";
      const vlan = opTrunk(st, k) ? "trunk" : String(c.access || 1);
      out.push(pad(k, 13) + pad(c.desc.slice(0, 18), 19) + pad(status, 13) + pad(vlan, 11) + (up ? "a-full a-1000 " : "  auto   auto ") + (k.startsWith("Po") ? "" : "10/100/1000BaseTX"));
    });
    return out;
  }
  function showStpSummary(st) {
    const roots = [...st.vlans.keys()].sort((a, b) => a - b).filter((v) => { const x = stpVlan(st, v); return x && x.isRoot; });
    const onoff = (b) => (b ? "is enabled" : "is disabled");
    return [
      "Switch is in " + st.stp.mode + " mode",
      "Root bridge for: " + (roots.length ? roots.map((v) => "VLAN" + String(v).padStart(4, "0")).join(", ") : "none"),
      "Extended system ID                      is enabled",
      "Portfast Default                        " + onoff(st.stp.portfastDefault),
      "Portfast Edge BPDU Guard Default        " + onoff(st.stp.bpduguardDefault),
      "Portfast Edge BPDU Filter Default       is disabled",
      "Loopguard Default                       is disabled",
    ];
  }
  function showStpInconsistent(st) {
    const out = ["Name                 Interface                Inconsistency", "-------------------- ------------------------ ------------------"];
    let n = 0;
    [...st.vlans.keys()].sort((a, b) => a - b).forEach((v) => {
      const x = stpVlan(st, v);
      if (!x) return;
      x.ports.filter((p) => p.inc).forEach((p) => { n++; out.push(pad("VLAN" + String(v).padStart(4, "0"), 21) + pad(longIf(p.k), 25) + "Root Inconsistent"); });
    });
    out.push("", "Number of inconsistent ports (segments) in the system : " + n);
    return out;
  }

  function ifConfigLines(st, k) {
    const c = st.ifs[k], out = ["interface " + longIf(k)];
    if (c.desc) out.push(" description " + c.desc);
    if (c.access !== 1) out.push(" switchport access vlan " + c.access);
    if (c.encap) out.push(" switchport trunk encapsulation " + c.encap);
    if (c.native !== 1) out.push(" switchport trunk native vlan " + c.native);
    if (c.allowed != null) out.push(" switchport trunk allowed vlan " + fmtVlans(c.allowed));
    if (c.mode) out.push(" switchport mode " + c.mode);
    if (c.nonego) out.push(" switchport nonegotiate");
    if (c.shut) out.push(" shutdown");
    if (c.portfast) out.push(" spanning-tree portfast");
    if (c.bpduguard === true) out.push(" spanning-tree bpduguard enable");
    if (c.bpduguard === false) out.push(" spanning-tree bpduguard disable");
    if (c.guard === "root") out.push(" spanning-tree guard root");
    if (c.stpCost) out.push(" spanning-tree cost " + c.stpCost);
    Object.keys(c.stpVlanCost || {}).forEach((v) => out.push(" spanning-tree vlan " + v + " cost " + c.stpVlanCost[v]));
    if (c.stpPrio != null) out.push(" spanning-tree port-priority " + c.stpPrio);
    Object.keys(c.stpVlanPrio || {}).forEach((v) => out.push(" spanning-tree vlan " + v + " port-priority " + c.stpVlanPrio[v]));
    if (c.group) out.push(" channel-group " + c.group + " mode " + c.gmode);
    return out;
  }
  function withHeader(body) {
    const text = body.join("\n");
    return ["Building configuration...", "", "Current configuration : " + (text.length + 1) + " bytes"].concat(body);
  }
  function showRun(st) {
    const body = ["!", "version 17.9", "hostname " + st.host, "!", "vtp mode transparent", "!", "spanning-tree mode " + st.stp.mode];
    if (st.stp.portfastDefault) body.push("spanning-tree portfast default");
    if (st.stp.bpduguardDefault) body.push("spanning-tree portfast bpduguard default");
    body.push("spanning-tree extend system-id");
    if (st.errRecovery) body.push("errdisable recovery cause bpduguard");
    Object.keys(st.stp.prio).map(Number).sort((a, b) => a - b).forEach((v) => body.push("spanning-tree vlan " + v + " priority " + st.stp.prio[v]));
    body.push("!");
    [...st.vlans.keys()].filter((v) => v !== 1).sort((a, b) => a - b).forEach((v) => {
      body.push("vlan " + v);
      if (st.vlans.get(v) !== vlanName(v)) body.push(" name " + st.vlans.get(v));
      body.push("!");
    });
    Object.keys(st.ifs).sort(ifSort).forEach((k) => body.push(...ifConfigLines(st, k), "!"));
    body.push(...monLines(st));
    body.push("end");
    return withHeader(body);
  }
  function showRunIf(st, k) {
    if (!st.ifs[k]) return ["%Invalid interface type and number"];
    return withHeader(["!", ...(st.dev === "rt" ? routerIfLines(st, k) : ifConfigLines(st, k)), "end"]);
  }

  // ---------------------------------------------------------------- ルータ: IP アドレス
  function parseIp(t) {
    const m = String(t).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m || m.slice(1).some((x) => +x > 255)) return null;
    return m.slice(1).map(Number).join(".");
  }
  const ip2n = (s) => s.split(".").reduce((a, x) => a * 256 + +x, 0);
  const n2ip = (n) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join(".");
  const len2n = (len) => 2 ** 32 - 2 ** (32 - len);
  function maskLen(mask) {
    const n = ip2n(mask);
    for (let len = 0; len <= 32; len++) if (len2n(len) === n) return len;
    return null; // 1 が連続していないマスク
  }
  const lenMask = (len) => n2ip(len2n(len));
  const netOf = (addr, len) => n2ip(ip2n(addr) - (ip2n(addr) % 2 ** (32 - len)));
  const inNet = (addr, net, len) => netOf(addr, len) === net;
  const classfulLen = (net) => { const a = +net.split(".")[0]; return a < 128 ? 8 : a < 192 ? 16 : 24; };
  const areaNum = (a) => (String(a).includes(".") ? ip2n(String(a)) : +a);
  const ifLen = (c) => maskLen(c.ip.mask);
  // ワイルドカードマスクで一致を見る（0 のビットだけ比べる）
  const wildMatch = (addr, net, wild) => ((ip2n(addr) & ~ip2n(wild)) >>> 0) === ((ip2n(net) & ~ip2n(wild)) >>> 0);

  function setIp(st, k, addr, mask) {
    if (!st.ifs[k]) st.ifs[k] = newIf();
    st.ifs[k].ip = { addr, mask };
    st.ifs[k].shut = false;
  }

  // 直結の経路（C と L）
  function connectedRoutes(st) {
    const out = [];
    Object.keys(st.ifs).forEach((k) => {
      const c = st.ifs[k];
      if (!c.ip || c.vrf || !linkUp(st, k)) return; // VRF のインタフェースは、ふつうのテーブルには載らない
      const len = ifLen(c);
      out.push({ code: "C", net: netOf(c.ip.addr, len), len, ad: 0, metric: 0, ifk: k });
      if (len < 32) out.push({ code: "L", net: c.ip.addr, len: 32, ad: 0, metric: 0, ifk: k });
    });
    return out;
  }

  // ---------------------------------------------------------------- ルータ: OSPF
  function newOspf(st, pid) {
    return { pid, cfgRid: null, rid: ridCandidate(st), networks: [], passive: [], nonPassive: [], passiveDefault: false, refbw: 100 };
  }
  // ルータ ID の候補: いちばん大きいループバックの IP、なければ動いているインタフェースのいちばん大きい IP
  function ridCandidate(st) {
    const ips = (f) => Object.keys(st.ifs).filter(f).map((k) => st.ifs[k].ip.addr);
    let pool = ips((k) => k.startsWith("Lo") && st.ifs[k].ip && !st.ifs[k].shut);
    if (!pool.length) pool = ips((k) => st.ifs[k].ip && linkUp(st, k));
    return pool.sort((a, b) => ip2n(b) - ip2n(a))[0] || null;
  }
  // そのインタフェースが OSPF のどのエリアに入っているか（インタフェースでの設定が network より優先）
  function ospfArea(st, k) {
    const c = st.ifs[k];
    if (!st.ospf || !c || !c.ip || !linkUp(st, k)) return null;
    if (c.ospfArea != null && c.ospfPid === st.ospf.pid) return { area: c.ospfArea, how: "Interface Enable" };
    const hit = st.ospf.networks.find((n) => wildMatch(c.ip.addr, n.addr, n.wild));
    return hit ? { area: hit.area, how: "Network Statement" } : null;
  }
  function isPassive(st, k) {
    const o = st.ospf;
    return o.passiveDefault ? !o.nonPassive.includes(k) : o.passive.includes(k);
  }
  const ospfNetType = (st, k) => (k.startsWith("Lo") ? "LOOPBACK" : k.startsWith("Tu") || st.ifs[k].ospfNet === "point-to-point" ? "POINT_TO_POINT" : "BROADCAST");
  const helloOf = (c) => c.hello || 10;
  const deadOf = (c) => c.dead || helloOf(c) * 4;
  function ospfCost(st, k) {
    const c = st.ifs[k];
    if (c.ospfCost) return c.ospfCost;
    if (k.startsWith("Lo")) return 1;
    if (k.startsWith("Tu")) return Math.max(1, Math.floor(st.ospf.refbw / 0.1)); // トンネルの帯域は 100 kbps
    return Math.max(1, Math.floor(st.ospf.refbw / 1000)); // GigabitEthernet は 1000 Mbps
  }

  // 隣接: リンクの相手ごとに、条件がそろっているかを見る
  function ospfAdj(st) {
    const out = [];
    if (!st.ospf || !st.ospf.rid) return out;
    Object.keys(st.links).sort(ifSortBrief).forEach((k) => {
      const p = st.links[k].ospf;
      if (!p) return;
      const c = st.ifs[k], a = ospfArea(st, k);
      if (!a || isPassive(st, k)) return;
      const len = ifLen(c);
      let fail = null;
      if (!inNet(p.ip, netOf(c.ip.addr, len), len) || (p.len || len) !== len) fail = "subnet";
      else if (areaNum(a.area) !== areaNum(p.area)) fail = "area";
      else if (helloOf(c) !== (p.hello || 10) || deadOf(c) !== (p.dead || (p.hello || 10) * 4)) fail = "timers";
      else if (p.rid === st.ospf.rid) fail = "rid";
      const myType = ospfNetType(st, k);
      const peerType = p.net === "point-to-point" ? "POINT_TO_POINT" : "BROADCAST";
      let myRole = "P2P", peerRole = "-", dr = null, bdr = null;
      if (myType === "BROADCAST") {
        // DR・BDR の選出: 優先度が大きい方、同じならルータ ID が大きい方。優先度 0 はならない
        const me = { who: "me", prio: c.ospfPrio != null ? c.ospfPrio : 1, rid: st.ospf.rid, ip: c.ip.addr };
        const him = { who: "him", prio: p.prio != null ? p.prio : 1, rid: p.rid, ip: p.ip };
        const cand = (fail ? [me] : [me, him]).filter((x) => x.prio > 0)
          .sort((x, y) => y.prio - x.prio || ip2n(y.rid) - ip2n(x.rid));
        dr = cand[0] || null;
        bdr = cand[1] || null;
        const role = (w) => (dr && dr.who === w ? "DR" : bdr && bdr.who === w ? "BDR" : "DROTHER");
        myRole = role("me");
        peerRole = role("him");
      }
      out.push({ k, p, fail, full: !fail, myType, peerType, myRole, peerRole, dr, bdr, area: a.area, routesOk: !fail && myType === peerType });
    });
    return out;
  }

  function ospfRoutes(st) {
    const best = new Map();
    ospfAdj(st).filter((n) => n.routesOk).forEach((n) => {
      (n.p.routes || []).forEach((r) => {
        const e2 = r.type === "O E2";
        const metric = e2 ? r.cost : r.cost + ospfCost(st, n.k);
        const key = r.net + "/" + r.len;
        const entry = { code: r.type || "O", net: r.net, len: r.len, ad: 110, metric, via: [{ ip: n.p.ip, ifk: n.k }] };
        const cur = best.get(key);
        if (!cur || metric < cur.metric) best.set(key, entry);
        else if (metric === cur.metric) cur.via.push(entry.via[0]);
      });
    });
    return [...best.values()];
  }

  // ---------------------------------------------------------------- ルータ: BGP
  function bgpPeers(st) {
    const out = [];
    if (!st.bgp) return out;
    st.bgp.neighbors.forEach((nb, ip) => {
      let link = null, k = null;
      Object.keys(st.links).forEach((x) => { if (st.links[x].bgp && st.links[x].bgp.ip === ip) { link = st.links[x].bgp; k = x; } });
      const c = k && st.ifs[k];
      let state = "Established", why = null;
      if (!link || !linkUp(st, k) || !c.ip || !inNet(ip, netOf(c.ip.addr, ifLen(c)), ifLen(c))) state = "Active"; // 相手に届かない
      else if (link.expectAs == null) state = "Active";
      else if (nb.remoteAs !== link.as) { state = "Idle"; why = "sent"; } // 相手の AS 番号の書き間違い
      else if (st.bgp.asn !== link.expectAs) { state = "Idle"; why = "recv"; } // 自分の AS 番号が相手の設定と違う
      else if (link.expectIp && link.expectIp !== c.ip.addr) state = "Active";
      out.push({ ip, nb, link, k, state, why });
    });
    return out;
  }
  const bgpRid = (st) => st.bgp.rid || ridCandidate(st) || "0.0.0.0";
  function bgpRoutes(st) {
    const out = [];
    bgpPeers(st).filter((p) => p.state === "Established").forEach((p) =>
      (p.link.routes || []).forEach((r) => out.push({ code: "B", net: r.net, len: r.len, ad: 20, metric: r.med || 0, via: [{ ip: p.ip }], path: r.path || String(p.link.as), origin: r.origin || "i" })));
    return out;
  }
  // network コマンドの経路は、ルーティングテーブルに同じ長さで載っているときだけ BGP の表に入る
  function bgpLocal(st) {
    const table = rib(st, true);
    return st.bgp.networks.filter((n) => table.some((r) => r.net === n.net && r.len === n.len && r.code !== "L"));
  }

  // ---------------------------------------------------------------- ルータ: ルーティングテーブル
  function rib(st, noBgp) {
    const cand = connectedRoutes(st).concat(staticRoutes(st), ospfRoutes(st), eigrpRoutes(st), !noBgp && st.bgp ? bgpRoutes(st) : []);
    const best = new Map();
    cand.forEach((r) => {
      const key = r.net + "/" + r.len;
      const cur = best.get(key);
      if (!cur || r.ad < cur.ad || (r.ad === cur.ad && r.metric < cur.metric)) best.set(key, r);
    });
    return [...best.values()].sort((a, b) => ip2n(a.net) - ip2n(b.net) || a.len - b.len);
  }
  function lookup(st, ip) {
    return rib(st).filter((r) => inNet(ip, r.net, r.len)).sort((a, b) => b.len - a.len)[0] || null;
  }
  function age(st, key) {
    if (!st.routeTimes[key]) st.routeTimes[key] = Date.now();
    const s = Math.floor((Date.now() - st.routeTimes[key]) / 1000);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, "0")).join(":");
  }

  const ROUTE_CODES = [
    "Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP",
    "       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area",
    "       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2",
    "       E1 - OSPF external type 1, E2 - OSPF external type 2",
    "       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2",
    "       ia - IS-IS inter area, * - candidate default, U - per-user static route",
    "       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP",
    "       a - application route",
    "       + - replicated route, % - next hop override, p - overrides from PfR",
    "",
  ];
  function showIpRoute(st, only, vrf) {
    const all = vrf ? vrfRib(st, vrf) : rib(st);
    const routes = all.filter((r) => !only || (only === "connected" ? r.code === "C" || r.code === "L" : only === "static" ? r.code === "S" : only === "eigrp" ? r.code === "D" : r.code.startsWith(only === "ospf" ? "O" : "B")));
    const out = (vrf ? ["", "Routing Table: " + vrf] : []).concat(ROUTE_CODES.slice());
    const def = all.find((r) => r.len === 0 && r.via);
    out.push(def ? "Gateway of last resort is " + def.via[0].ip + " to network 0.0.0.0" : "Gateway of last resort is not set", "");
    const emitRoute = (r, width, withLen) => {
      const code = r.len === 0 ? r.code + "*" : r.code;
      const dest = r.net + (withLen ? "/" + r.len : "");
      if (!r.via) { out.push(code.padEnd(width) + dest + " is directly connected, " + longIf(r.ifk)); return; }
      const t = age(st, r.code + r.net + "/" + r.len);
      r.via.forEach((v, i) => {
        const body = "[" + r.ad + "/" + r.metric + "] via " + v.ip + ", " + t + (v.ifk ? ", " + longIf(v.ifk) : "");
        out.push(i === 0 ? code.padEnd(width) + dest + " " + body : " ".repeat(width + dest.length + 1) + body);
      });
    };
    // クラスフルのネットワークごとにまとめて出す（IOS と同じ）
    const groups = new Map();
    routes.forEach((r) => {
      const cl = classfulLen(r.net);
      const key = r.len < cl ? "super " + r.net + "/" + r.len : netOf(r.net, cl) + "/" + cl;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    });
    groups.forEach((rs, key) => {
      if (key.startsWith("super ") || (rs.length === 1 && rs[0].len === classfulLen(rs[0].net))) { rs.forEach((r) => emitRoute(r, 6, true)); return; }
      const [major, cl] = key.split("/");
      const lens = new Set(rs.map((r) => r.len));
      if (lens.size === 1) out.push("      " + major + "/" + [...lens][0] + " is subnetted, " + rs.length + " subnets");
      else out.push("      " + major + "/" + cl + " is variably subnetted, " + rs.length + " subnets, " + lens.size + " masks");
      rs.forEach((r) => emitRoute(r, 9, lens.size > 1));
    });
    return out;
  }

  function showIpIntBrief(st) {
    const out = ["Interface              IP-Address      OK? Method Status                Protocol"];
    Object.keys(st.ifs).sort(ifSortBrief).forEach((k) => {
      const c = st.ifs[k];
      const status = c.shut ? "administratively down" : linkUp(st, k) || k.startsWith("Tu") ? "up" : "down";
      const proto = linkUp(st, k) ? "up" : "down";
      out.push(pad(longIf(k), 23) + pad(c.ip ? c.ip.addr : "unassigned", 16) + "YES " + pad(c.ip ? "manual" : "unset", 7) + pad(status, 22) + proto);
    });
    return out;
  }

  function showOspfNeighbor(st) {
    const out = ["", "Neighbor ID     Pri   State           Dead Time   Address         Interface"];
    const now = Math.floor(Date.now() / 1000);
    ospfAdj(st).filter((n) => n.full).forEach((n) => {
      const c = st.ifs[n.k];
      const dead = deadOf(c) - (now % helloOf(c));
      const state = "FULL/" + (n.myType === "BROADCAST" ? n.peerRole : " -");
      out.push(pad(n.p.rid, 16) + String(n.p.prio != null ? n.p.prio : 1).padStart(3) + "   " + pad(state, 16) + pad("00:00:" + String(dead).padStart(2, "0"), 12) + pad(n.p.ip, 16) + longIf(n.k));
    });
    return out;
  }

  const ospfIfs = (st) => Object.keys(st.ifs).sort(ifSortRun).filter((k) => ospfArea(st, k));
  function ospfIfState(st, k) {
    const type = ospfNetType(st, k);
    if (type === "LOOPBACK") return "LOOP";
    if (type === "POINT_TO_POINT") return "P2P";
    const n = ospfAdj(st).find((x) => x.k === k);
    return n ? n.myRole : "DR";
  }
  function showOspfIntBrief(st) {
    const out = ["Interface    PID   Area            IP Address/Mask    Cost  State Nbrs F/C"];
    ospfIfs(st).forEach((k) => {
      const c = st.ifs[k], a = ospfArea(st, k);
      const nb = ospfAdj(st).filter((x) => x.k === k && x.full).length;
      out.push(pad(k, 13) + pad(st.ospf.pid, 6) + pad(a.area, 16) + pad(c.ip.addr + "/" + ifLen(c), 19) + pad(ospfCost(st, k), 6) + pad(ospfIfState(st, k), 6) + nb + "/" + nb);
    });
    return out;
  }
  function showOspfInt(st, k) {
    const c = st.ifs[k];
    if (!c) return ["%Invalid interface type and number"];
    const up = linkUp(st, k);
    const head = longIf(k) + " is " + (c.shut ? "administratively down" : up ? "up" : "down") + ", line protocol is " + (up ? "up" : "down") + " ";
    const a = ospfArea(st, k);
    if (!a) return [head, "  OSPF not enabled on this interface"];
    const type = ospfNetType(st, k);
    const out = [
      head,
      "  Internet Address " + c.ip.addr + "/" + ifLen(c) + ", Area " + a.area + ", Attached via " + a.how,
      "  Process ID " + st.ospf.pid + ", Router ID " + st.ospf.rid + ", Network Type " + type + ", Cost: " + ospfCost(st, k),
    ];
    if (type === "LOOPBACK") return out.concat(["  Loopback interface is treated as a stub Host"]);
    const n = ospfAdj(st).find((x) => x.k === k);
    const prio = c.ospfPrio != null ? c.ospfPrio : 1;
    out.push("  Transmit Delay is 1 sec, State " + ospfIfState(st, k) + (type === "BROADCAST" ? ", Priority " + prio : ""));
    if (type === "BROADCAST") {
      const who = (x) => (x.who === "me" ? st.ospf.rid + ", Interface address " + c.ip.addr : x.rid + ", Interface address " + x.ip);
      if (n && n.dr) out.push("  Designated Router (ID) " + who(n.dr));
      else if (!n) out.push("  Designated Router (ID) " + st.ospf.rid + ", Interface address " + c.ip.addr);
      if (n && n.bdr) out.push("  Backup Designated router (ID) " + who(n.bdr));
      else out.push("  No backup designated router on this network");
    }
    out.push("  Timer intervals configured, Hello " + helloOf(c) + ", Dead " + deadOf(c) + ", Wait " + deadOf(c) + ", Retransmit 5");
    if (isPassive(st, k)) out.push("    No Hellos (Passive interface)");
    else out.push("    Hello due in 00:00:0" + (helloOf(c) > 9 ? 3 : 1));
    const full = n && n.full ? 1 : 0;
    out.push("  Neighbor Count is " + full + ", Adjacent neighbor count is " + full);
    if (full) out.push("    Adjacent with neighbor " + n.p.rid + (n.peerRole === "DR" ? "  (Designated Router)" : n.peerRole === "BDR" ? "  (Backup Designated Router)" : ""));
    out.push("  Suppress hello for 0 neighbor(s)");
    return out;
  }

  function showIpProtocols(st) {
    const out = ["*** IP Routing is NSF aware ***", ""];
    if (st.ospf) {
      const o = st.ospf;
      const areas = new Set(ospfIfs(st).map((k) => areaNum(ospfArea(st, k).area)));
      out.push('Routing Protocol is "ospf ' + o.pid + '"', "  Outgoing update filter list for all interfaces is not set", "  Incoming update filter list for all interfaces is not set",
        "  Router ID " + o.rid, "  Number of areas in this router is " + areas.size + ". " + areas.size + " normal 0 stub 0 nssa", "  Maximum path: 4", "  Routing for Networks:");
      o.networks.forEach((n) => out.push("    " + n.addr + " " + n.wild + " area " + n.area));
      const explicit = ospfIfs(st).filter((k) => ospfArea(st, k).how === "Interface Enable");
      if (explicit.length) out.push("  Routing on Interfaces Configured Explicitly:", ...explicit.map((k) => "    " + longIf(k)));
      const pas = Object.keys(st.ifs).sort(ifSortBrief).filter((k) => !k.startsWith("Lo") && isPassive(st, k));
      if (pas.length) out.push("  Passive Interface(s):", ...pas.map((k) => "    " + longIf(k)));
      out.push("  Routing Information Sources:", "    Gateway         Distance      Last Update");
      ospfAdj(st).filter((n) => n.routesOk).forEach((n) => out.push("    " + pad(n.p.rid, 16) + String(110).padStart(8) + "      " + age(st, "src" + n.p.rid)));
      out.push("  Distance: (default is 110)", "");
    }
    if (st.eigrp) out.push(...eigrpProtoLines(st));
    if (st.bgp) {
      out.push('Routing Protocol is "bgp ' + st.bgp.asn + '"', "  Outgoing update filter list for all interfaces is not set", "  Incoming update filter list for all interfaces is not set",
        "  IGP synchronization is disabled", "  Automatic route summarization is disabled", "  Neighbor(s):", "    Address          FiltIn FiltOut DistIn DistOut Weight RouteMap");
      st.bgp.neighbors.forEach((nb, ip) => out.push("    " + ip));
      out.push("  Maximum path: 1", "  Distance: external 20 internal 200 local 200", "");
    }
    return out;
  }

  function showBgpSummary(st) {
    if (!st.bgp) return ["% BGP not active"];
    const peers = bgpPeers(st);
    const local = bgpLocal(st), recv = bgpRoutes(st);
    const ver = local.length + recv.length + 1;
    const out = [
      "BGP router identifier " + bgpRid(st) + ", local AS number " + st.bgp.asn,
      "BGP table version is " + ver + ", main routing table version " + ver,
      local.length + recv.length + " network entries using " + (local.length + recv.length) * 248 + " bytes of memory",
      "",
      "Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
    ];
    peers.forEach((p) => {
      const est = p.state === "Established";
      const n = est ? (p.link.routes || []).length : 0;
      out.push(pad(p.ip, 16) + "4" + String(p.nb.remoteAs).padStart(13) + String(est ? 8 : 0).padStart(8) + String(est ? 7 : 0).padStart(8) + String(est ? ver : 1).padStart(9) +
        "    0    0 " + pad(est ? age(st, "bgp" + p.ip) : "never", 9) + (est ? String(n).padStart(8) : p.state));
    });
    return out;
  }
  function showBgp(st) {
    if (!st.bgp) return ["% BGP not active"];
    const rows = bgpLocal(st).map((n) => ({ net: n.net, len: n.len, nh: "0.0.0.0", metric: "0", weight: 32768, path: "", origin: "i" }))
      .concat(bgpRoutes(st).map((r) => ({ net: r.net, len: r.len, nh: r.via[0].ip, metric: String(r.metric), weight: 0, path: r.path + " ", origin: r.origin })))
      .sort((a, b) => ip2n(a.net) - ip2n(b.net));
    if (!rows.length) return [];
    const out = [
      "BGP table version is " + (rows.length + 1) + ", local router ID is " + bgpRid(st),
      "Status codes: s suppressed, d damped, h history, * valid, > best, i - internal,",
      "              r RIB-failure, S Stale, m multipath, b backup-path, f RT-Filter,",
      "              x best-external, a additional-path, c RIB-compressed,",
      "              t secondary path, L long-lived-stale,",
      "Origin codes: i - IGP, e - EGP, ? - incomplete",
      "RPKI validation codes: V valid, I invalid, N Not found",
      "",
      "     Network          Next Hop            Metric LocPrf Weight Path",
    ];
    rows.forEach((r) => {
      const net = r.len === classfulLen(r.net) && r.net.endsWith(".0") && r.len !== 0 ? r.net : r.len === 0 ? r.net : r.net + "/" + r.len;
      out.push(" *>   " + pad(net, 17) + pad(r.nh, 20) + String(r.metric).padStart(6) + "       " + String(r.weight).padStart(6) + " " + r.path + r.origin);
    });
    return out;
  }

  function ping(st, ip) {
    const local = Object.values(st.ifs).some((c) => c.ip && c.ip.addr === ip);
    const r = lookup(st, ip);
    let ok = local;
    if (!ok && r) {
      if (r.via) ok = true;
      else ok = Object.keys(st.links).some((k) => k === r.ifk && [st.links[k].ospf, st.links[k].eigrp, st.links[k].bgp, st.links[k]].some((x) => x && (x.ip === ip || (x.hosts || []).includes(ip))));
    }
    return [
      "Type escape sequence to abort.",
      "Sending 5, 100-byte ICMP Echos to " + ip + ", timeout is 2 seconds:",
      ok ? "!!!!!" : ".....",
      ok ? "Success rate is 100 percent (5/5), round-trip min/avg/max = 1/1/2 ms" : "Success rate is 0 percent (0/5)",
    ];
  }

  function routerIfLines(st, k) {
    const c = st.ifs[k], out = ["interface " + longIf(k)];
    if (c.desc) out.push(" description " + c.desc);
    if (c.bw) out.push(" bandwidth " + c.bw);
    if (c.vrf) out.push((st.vrfs[c.vrf] && st.vrfs[c.vrf].legacy ? " ip vrf forwarding " : " vrf forwarding ") + c.vrf);
    out.push(c.ip ? " ip address " + c.ip.addr + " " + c.ip.mask : " no ip address");
    out.push(...tunIfLines(st, k));
    if (c.ospfNet) out.push(" ip ospf network " + c.ospfNet);
    if (c.hello) out.push(" ip ospf hello-interval " + c.hello);
    if (c.dead) out.push(" ip ospf dead-interval " + c.dead);
    if (c.ospfPrio != null) out.push(" ip ospf priority " + c.ospfPrio);
    if (c.ospfArea != null) out.push(" ip ospf " + c.ospfPid + " area " + c.ospfArea);
    if (c.ospfCost) out.push(" ip ospf cost " + c.ospfCost);
    out.push(...svcIfLines(st, k));
    if (c.aclIn) out.push(" ip access-group " + c.aclIn + " in");
    if (c.aclOut) out.push(" ip access-group " + c.aclOut + " out");
    if (c.dly != null) out.push(" delay " + c.dly);
    if (c.spIn) out.push(" service-policy input " + c.spIn);
    if (c.spOut) out.push(" service-policy output " + c.spOut);
    if (c.shut) out.push(" shutdown");
    return out;
  }
  function showRunRouter(st) {
    const body = ["!", "version 17.9", "hostname " + st.host, "!"];
    body.push(...virtHeadLines(st));
    body.push(...secureHeadLines(st));
    body.push(...qosHeadLines(st));
    Object.keys(st.ifs).sort(ifSortRun).forEach((k) => body.push(...routerIfLines(st, k), "!"));
    if (st.ospf) {
      const o = st.ospf;
      body.push("router ospf " + o.pid);
      if (o.cfgRid) body.push(" router-id " + o.cfgRid);
      if (o.refbw !== 100) body.push(" auto-cost reference-bandwidth " + o.refbw);
      if (o.passiveDefault) body.push(" passive-interface default", ...o.nonPassive.sort(ifSortBrief).map((k) => " no passive-interface " + longIf(k)));
      else body.push(...o.passive.sort(ifSortBrief).map((k) => " passive-interface " + longIf(k)));
      o.networks.forEach((n) => body.push(" network " + n.addr + " " + n.wild + " area " + n.area));
      body.push("!");
    }
    body.push(...eigrpRunLines(st));
    if (st.bgp) {
      body.push("router bgp " + st.bgp.asn);
      if (st.bgp.rid) body.push(" bgp router-id " + st.bgp.rid);
      body.push(" bgp log-neighbor-changes");
      st.bgp.networks.forEach((n) => body.push(" network " + n.net + (n.len === classfulLen(n.net) ? "" : " mask " + lenMask(n.len))));
      st.bgp.neighbors.forEach((nb, ip) => body.push(" neighbor " + ip + " remote-as " + nb.remoteAs));
      body.push("!");
    }
    body.push(...svcGlobalLines(st));
    body.push(...slaRunLines(st));
    body.push(...mgmtLines(st));
    body.push(...virtTailLines(st));
    body.push(...secureAclLines(st));
    body.push(...cpLines(st));
    body.push(...secureLineLines(st));
    body.push(...eemLines(st));
    body.push("end");
    return withHeader(body);
  }

  // ---------------------------------------------------------------- ルータのコマンド
  const ospfOnIfs = (c, fn) => c.st.ctx.forEach((k) => fn(c.st.ifs[k], k));
  function needOspf(c) {
    return c.st.ospf;
  }
  const ROUTER_DEFS = [
    ["user priv", "show ip interface brief", (c) => c.out(showIpIntBrief(c.st)), "rt"],
    ["user priv", "show ip route", (c) => c.out(showIpRoute(c.st)), "rt"],
    ["user priv", "show ip route (ospf|eigrp|bgp|connected|static)", (c) => c.out(showIpRoute(c.st, c.cmd.ctx.split(" ").pop())), "rt"],
    ["user priv", "show ip ospf neighbor", (c) => c.out(c.st.ospf ? showOspfNeighbor(c.st) : []), "rt"],
    ["user priv", "show ip ospf interface", (c) => c.out(c.st.ospf ? ospfIfs(c.st).flatMap((k) => showOspfInt(c.st, k)) : []), "rt"],
    ["user priv", "show ip ospf interface brief", (c) => c.out(c.st.ospf ? showOspfIntBrief(c.st) : []), "rt"],
    ["user priv", "show ip ospf interface <if>", (c) => c.out(c.st.ospf ? showOspfInt(c.st, c.args[0]) : []), "rt"],
    ["user priv", "show ip protocols", (c) => c.out(showIpProtocols(c.st)), "rt"],
    ["user priv", "show ip bgp", (c) => c.out(showBgp(c.st)), "rt"],
    ["user priv", "show ip bgp summary", (c) => c.out(showBgpSummary(c.st)), "rt"],
    ["user priv", "ping <ip>", (c) => c.out(ping(c.st, c.args[0])), "rt"],
    ["priv", "clear ip ospf process", (c) => c.confirm("Reset ALL OSPF processes? [no]: ", () => {
      if (!c.st.ospf) return;
      c.st.ospf.rid = c.st.ospf.cfgRid || ridCandidate(c.st);
      c.st.ospfRestart = true;
    }), "rt"],

    ["config", "router ospf <pid>", (c) => {
      if (c.st.ospf && c.st.ospf.pid !== c.args[0]) { c.out(["% 演習では OSPF のプロセスは1つだけ使える（いまはプロセス " + c.st.ospf.pid + "）"]); return; }
      if (!c.st.ospf) c.st.ospf = newOspf(c.st, c.args[0]);
      c.st.mode = "rospf"; c.st.ctx = null;
    }, "rt"],
    ["config", "no router ospf <pid>", (c) => { if (c.st.ospf && c.st.ospf.pid === c.args[0]) c.st.ospf = null; }, "rt"],
    ["config", "router bgp <asn>", (c) => {
      if (c.st.bgp && c.st.bgp.asn !== c.args[0]) { c.out(["% BGP is already running; AS is " + c.st.bgp.asn]); return; }
      if (!c.st.bgp) c.st.bgp = { asn: c.args[0], rid: null, neighbors: new Map(), networks: [] };
      c.st.mode = "rbgp"; c.st.ctx = null;
    }, "rt"],
    ["config", "no router bgp <asn>", (c) => { if (c.st.bgp && c.st.bgp.asn === c.args[0]) c.st.bgp = null; }, "rt"],

    ["if", "ip address <ip> <mask>", (c) => {
      const [addr, mask] = c.args, len = maskLen(mask);
      if (len == null) { c.out(["Bad mask 0x" + ip2n(mask).toString(16).toUpperCase() + " for address " + addr]); return; }
      const k = c.st.ctx[0];
      const clash = Object.keys(c.st.ifs).find((x) => x !== k && c.st.ifs[x].ip && !c.st.ifs[x].shut && (c.st.ifs[x].vrf || null) === (c.st.ifs[k].vrf || null) &&
        (inNet(addr, netOf(c.st.ifs[x].ip.addr, ifLen(c.st.ifs[x])), Math.min(len, ifLen(c.st.ifs[x])))));
      if (clash) { c.out(["% " + netOf(addr, len) + " overlaps with " + longIf(clash)]); return; }
      c.st.ifs[k].ip = { addr, mask };
    }, "rt"],
    ["if", "no ip address", (c) => ospfOnIfs(c, (i) => (i.ip = null)), "rt"],
    ["if", "ip ospf <pid> area <area>", (c) => ospfOnIfs(c, (i) => { i.ospfPid = c.args[0]; i.ospfArea = c.args[1]; }), "rt"],
    ["if", "no ip ospf <pid> area <area>", (c) => ospfOnIfs(c, (i) => { i.ospfPid = null; i.ospfArea = null; }), "rt"],
    ["if", "no ip ospf <pid> area", (c) => ospfOnIfs(c, (i) => { i.ospfPid = null; i.ospfArea = null; }), "rt"],
    ["if", "ip ospf cost <cost>", (c) => ospfOnIfs(c, (i) => (i.ospfCost = c.args[0])), "rt"],
    ["if", "no ip ospf cost", (c) => ospfOnIfs(c, (i) => (i.ospfCost = null)), "rt"],
    ["if", "ip ospf priority <oprio>", (c) => ospfOnIfs(c, (i) => (i.ospfPrio = c.args[0])), "rt"],
    ["if", "no ip ospf priority", (c) => ospfOnIfs(c, (i) => (i.ospfPrio = null)), "rt"],
    ["if", "ip ospf network (point-to-point|broadcast)", (c) => ospfOnIfs(c, (i) => (i.ospfNet = c.cmd.ctx.endsWith("point-to-point") ? "point-to-point" : null)), "rt"],
    ["if", "no ip ospf network", (c) => ospfOnIfs(c, (i) => (i.ospfNet = null)), "rt"],
    ["if", "ip ospf hello-interval <secs>", (c) => ospfOnIfs(c, (i) => (i.hello = c.args[0] === 10 ? null : c.args[0])), "rt"],
    ["if", "no ip ospf hello-interval", (c) => ospfOnIfs(c, (i) => (i.hello = null)), "rt"],
    ["if", "ip ospf dead-interval <secs>", (c) => ospfOnIfs(c, (i) => (i.dead = c.args[0])), "rt"],
    ["if", "no ip ospf dead-interval", (c) => ospfOnIfs(c, (i) => (i.dead = null)), "rt"],

    ["rospf", "router-id <ip>", (c) => {
      const o = c.st.ospf;
      o.cfgRid = c.args[0];
      if (o.rid === o.cfgRid) return;
      if (ospfAdj(c.st).some((n) => n.full)) c.out(['% OSPF: Reload or use "clear ip ospf process" command, for this to take effect']);
      else o.rid = o.cfgRid;
    }, "rt"],
    ["rospf", "no router-id", (c) => { c.st.ospf.cfgRid = null; }, "rt"],
    ["rospf", "network <ip> <wild> area <area>", (c) => {
      const [addr, wild, area] = c.args, o = c.st.ospf;
      const same = o.networks.find((n) => n.addr === addr && n.wild === wild);
      if (same && areaNum(same.area) !== areaNum(area)) {
        c.out(["% 同じ network がエリア " + same.area + " で設定済み。先に no network " + addr + " " + wild + " area " + same.area + " で消す（演習用の表示）"]);
        return;
      }
      if (!same) o.networks.push({ addr, wild, area });
    }, "rt"],
    ["rospf", "no network <ip> <wild> area <area>", (c) => {
      const [addr, wild, area] = c.args, o = c.st.ospf;
      const i = o.networks.findIndex((n) => n.addr === addr && n.wild === wild && areaNum(n.area) === areaNum(area));
      if (i < 0) { c.out(["% OSPF: Network " + addr + " " + wild + " area " + area + " is not configured"]); return; }
      o.networks.splice(i, 1);
    }, "rt"],
    ["rospf", "passive-interface <if>", (c) => {
      const o = c.st.ospf, k = c.args[0];
      if (o.passiveDefault) o.nonPassive = o.nonPassive.filter((x) => x !== k);
      else if (!o.passive.includes(k)) o.passive.push(k);
    }, "rt"],
    ["rospf", "no passive-interface <if>", (c) => {
      const o = c.st.ospf, k = c.args[0];
      if (o.passiveDefault) { if (!o.nonPassive.includes(k)) o.nonPassive.push(k); }
      else o.passive = o.passive.filter((x) => x !== k);
    }, "rt"],
    ["rospf", "passive-interface default", (c) => { const o = c.st.ospf; o.passiveDefault = true; o.nonPassive = []; o.passive = []; }, "rt"],
    ["rospf", "no passive-interface default", (c) => { const o = c.st.ospf; o.passiveDefault = false; o.nonPassive = []; o.passive = []; }, "rt"],
    ["rospf", "auto-cost reference-bandwidth <refbw>", (c) => {
      c.st.ospf.refbw = c.args[0];
      c.out(["% OSPF: Reference bandwidth is changed.", "        Please ensure reference bandwidth is consistent across all routers."]);
    }, "rt"],
    ["rospf", "no auto-cost reference-bandwidth", (c) => (c.st.ospf.refbw = 100), "rt"],

    ["rbgp", "bgp router-id <ip>", (c) => (c.st.bgp.rid = c.args[0]), "rt"],
    ["rbgp", "neighbor <ip> remote-as <asn>", (c) => c.st.bgp.neighbors.set(c.args[0], { remoteAs: c.args[1] }), "rt"],
    ["rbgp", "no neighbor <ip>", (c) => c.st.bgp.neighbors.delete(c.args[0]), "rt"],
    ["rbgp", "network <ip> mask <mask>", (c) => {
      const len = maskLen(c.args[1]);
      if (len == null) { c.out(["% Invalid mask"]); return; }
      const net = netOf(c.args[0], len);
      if (!c.st.bgp.networks.some((n) => n.net === net && n.len === len)) c.st.bgp.networks.push({ net, len });
    }, "rt"],
    ["rbgp", "network <ip>", (c) => {
      const len = classfulLen(c.args[0]), net = netOf(c.args[0], len);
      if (!c.st.bgp.networks.some((n) => n.net === net && n.len === len)) c.st.bgp.networks.push({ net, len });
    }, "rt"],
    ["rbgp", "no network <ip> mask <mask>", (c) => {
      const len = maskLen(c.args[1]);
      c.st.bgp.networks = c.st.bgp.networks.filter((n) => !(n.net === netOf(c.args[0], len) && n.len === len));
    }, "rt"],
    ["rbgp", "no network <ip>", (c) => {
      const len = classfulLen(c.args[0]);
      c.st.bgp.networks = c.st.bgp.networks.filter((n) => !(n.net === netOf(c.args[0], len) && n.len === len));
    }, "rt"],
  ];


  // ---------------------------------------------------------------- ルータ: HSRP
  // 相手のルータ（link.hsrp）は最初から Active。こちらは、preempt があって優先度が高いときだけ Active を奪う
  function hsrpGroups(st) {
    const out = [];
    Object.keys(st.ifs).sort(ifSortBrief).forEach((k) => {
      const c = st.ifs[k];
      Object.keys(c.standby || {}).map(Number).sort((a, b) => a - b).forEach((g) => {
        const cfg = c.standby[g];
        const link = st.links[k] || {};
        const peer = link.hsrp && link.hsrp.group === g && (link.hsrp.version || 1) === (c.hsrpVersion || 1) ? link.hsrp : null;
        const vip = cfg.ip || (peer ? peer.vip : null);
        const prio = hsrpPrio(st, cfg);
        const key = k + "|" + g;
        let state;
        if (!linkUp(st, k) || !c.ip || !vip) state = "Init";
        else if (!peer) state = "Active";
        else if (peer.forced) state = peer.forced;
        else {
          const hisPrio = peer.prio != null ? peer.prio : 100;
          const mineBetter = prio > hisPrio || (prio === hisPrio && ip2n(c.ip.addr) > ip2n(peer.ip));
          const prev = st.hsrpMem[key] || "Standby"; // 相手が先に Active になっている
          if (prev === "Active") state = peer.preempt && !mineBetter ? "Standby" : "Active";
          else state = cfg.preempt && prio > hisPrio ? "Active" : "Standby";
        }
        out.push({ k, g, cfg, peer, vip, prio, state, key });
      });
    });
    return out;
  }
  const hsrpMac = (g, v) => (v === 2 ? "0000.0c9f.f" + g.toString(16).padStart(3, "0") : "0000.0c07.ac" + g.toString(16).padStart(2, "0"));
  function showStandbyBrief(st) {
    const out = ["                     P indicates configured to preempt.", "                     |", "Interface   Grp  Pri P State   Active          Standby         Virtual IP"];
    hsrpGroups(st).forEach((h) => {
      const act = h.state === "Active" ? "local" : h.peer && h.state !== "Init" ? h.peer.ip : "unknown";
      const sby = h.state === "Standby" ? "local" : h.peer && h.state === "Active" ? h.peer.ip : "unknown";
      out.push(pad(h.k, 12) + pad(h.g, 5) + String(h.prio).padStart(3) + " " + (h.cfg.preempt ? "P" : " ") + " " + pad(h.state, 8) + pad(act, 16) + pad(sby, 16) + (h.vip || "unknown"));
    });
    return out;
  }
  function showStandby(st) {
    const out = [];
    hsrpGroups(st).forEach((h) => {
      const v = st.ifs[h.k].hsrpVersion || 1;
      out.push(longIf(h.k) + " - Group " + h.g + (v === 2 ? " (version 2)" : ""), "  State is " + h.state);
      out.push("  Virtual IP address is " + (h.vip || "unknown"));
      out.push("  Active virtual MAC address is " + hsrpMac(h.g, v) + (h.state === "Active" ? " (MAC In Use)" : ""));
      out.push("    Local virtual MAC address is " + hsrpMac(h.g, v) + " (v" + v + " default)");
      out.push("  Hello time 3 sec, hold time 10 sec");
      out.push("  Preemption " + (h.cfg.preempt ? "enabled" : "disabled"));
      out.push("  Active router is " + (h.state === "Active" ? "local" : h.peer ? h.peer.ip + ", priority " + (h.peer.prio != null ? h.peer.prio : 100) : "unknown"));
      out.push("  Standby router is " + (h.state === "Standby" ? "local" : h.peer && h.state === "Active" ? h.peer.ip + ", priority " + (h.peer.prio != null ? h.peer.prio : 100) : "unknown"));
      out.push("  Priority " + h.prio + " (" + (h.cfg.prio != null ? "configured " + h.cfg.prio : "default 100") + ")");
      Object.keys(h.cfg.track || {}).forEach((n) => out.push("    Track object " + n + " state " + (!st.tracks[n] ? "Unknown" : trackUp(st, +n) ? "Up" : "Down") + " decrement " + h.cfg.track[n]));
      out.push('  Group name is "hsrp-' + h.k + "-" + h.g + '" (default)', "");
    });
    return out;
  }

  // ---------------------------------------------------------------- ルータ: アクセスリスト（標準）と NAT
  function aclPermits(st, n, ip) {
    const list = st.acls[n];
    if (!list) return false;
    for (const e of list) {
      const hit = e.any || (e.host ? e.host === ip : wildMatch(ip, e.addr, e.wild));
      if (hit) return e.action === "permit";
    }
    return false; // 最後に見えない deny がある
  }
  function aclLine(e) {
    return e.action + " " + (e.any ? "any" : e.host ? (e.forRun ? "host " : "") + e.host : e.addr + (e.forRun ? " " : ", wildcard bits ") + e.wild);
  }
  const natInside = (st) => Object.keys(st.ifs).sort(ifSortBrief).filter((k) => st.ifs[k].nat === "inside");
  const natOutside = (st) => Object.keys(st.ifs).sort(ifSortBrief).filter((k) => st.ifs[k].nat === "outside");
  // LAN の端末（link.hosts）が、インターネットの Web サーバと通信しているとして、変換の表を作る
  function natTranslations(st) {
    const out = [];
    const exitIf = natOutside(st).find((k) => linkUp(st, k) && st.ifs[k].ip);
    st.natStatic.forEach((r) => out.push({ pro: "---", ig: r.global, il: r.local, ol: "---", og: "---", stat: true }));
    if (!exitIf) return out;
    const dest = st.natDest || "198.51.100.10";
    const used = {};
    natInside(st).filter((k) => linkUp(st, k)).forEach((k) => {
      ((st.links[k] && st.links[k].hosts) || []).forEach((h, i) => {
        const port = 51000 + i * 7;
        const stat = st.natStatic.find((r) => r.local === h);
        let ig = null;
        if (stat) ig = stat.global;
        else {
          const rule = st.natDynamic.find((r) => aclPermits(st, r.acl, h));
          if (!rule) return;
          if (rule.iface) {
            const c = st.ifs[rule.iface];
            if (!c || !c.ip || st.ifs[rule.iface].nat !== "outside") return;
            if (!rule.overload && used[c.ip.addr]) return; // overload がないと、1つのアドレスは1台しか使えない
            ig = c.ip.addr;
          } else {
            const pool = st.pools[rule.pool];
            if (!pool) return;
            const free = [];
            for (let n = ip2n(pool.start); n <= ip2n(pool.end); n++) free.push(n2ip(n));
            ig = rule.overload ? free[0] : free.find((a) => !used[a]);
            if (!ig) return; // プールが足りない
          }
          used[ig] = true;
        }
        out.push({ pro: "tcp", ig: ig + ":" + port, il: h + ":" + port, ol: dest + ":443", og: dest + ":443", host: h });
      });
    });
    return out;
  }
  function showNatTranslations(st) {
    const rows = natTranslations(st);
    if (!rows.length) return [];
    const out = ["Pro Inside global         Inside local          Outside local         Outside global"];
    rows.sort((a, b) => (a.stat === b.stat ? 0 : a.stat ? 1 : -1)).forEach((r) => out.push(pad(r.pro, 4) + pad(r.ig, 22) + pad(r.il, 22) + pad(r.ol, 22) + r.og));
    out.push("Total number of translations: " + rows.length);
    return out;
  }
  function showNatStatistics(st) {
    const rows = natTranslations(st);
    const stat = rows.filter((r) => r.stat).length, ext = rows.filter((r) => r.pro === "tcp").length;
    const out = ["Total active translations: " + rows.length + " (" + stat + " static, " + (rows.length - stat) + " dynamic; " + ext + " extended)", "Outside interfaces:"];
    natOutside(st).forEach((k) => out.push("  " + longIf(k)));
    out.push("Inside interfaces:");
    natInside(st).forEach((k) => out.push("  " + longIf(k)));
    out.push("Hits: " + ext * 40 + "  Misses: " + ext, "Dynamic mappings:", "-- Inside Source");
    st.natDynamic.forEach((r, i) => out.push("[Id: " + (i + 1) + "] access-list " + r.acl + " " + (r.iface ? "interface " + longIf(r.iface) : "pool " + r.pool) + (r.overload ? " overload" : "") + " refcount " + rows.filter((x) => x.host && aclPermits(st, r.acl, x.host)).length));
    return out;
  }
  function showAccessLists(st) {
    const out = [];
    const rows = natTranslations(st);
    Object.keys(st.acls).map(Number).sort((a, b) => a - b).forEach((n) => {
      out.push("Standard IP access list " + n);
      st.acls[n].forEach((e) => {
        const hits = rows.filter((r) => r.host && (e.any || (e.host ? e.host === r.host : wildMatch(r.host, e.addr, e.wild)))).length;
        out.push("    " + e.seq + " " + aclLine(e) + (hits ? " (" + hits + " matches)" : ""));
      });
    });
    return out;
  }

  // ---------------------------------------------------------------- ルータ: NTP
  function reachable(st, ip) {
    return ping(st, ip)[2] === "!!!!!";
  }
  function ntpPeers(st) {
    const peers = st.ntp.map((ip) => {
      const s = st.ntpServers[ip];
      return { ip, ok: !!s && reachable(st, ip), stratum: s ? s.stratum : 16, ref: s ? s.ref : ".INIT." };
    });
    const best = peers.filter((p) => p.ok).sort((a, b) => a.stratum - b.stratum)[0];
    peers.forEach((p) => (p.mark = !p.ok ? " " : p === best ? "*" : "+"));
    return { peers, best };
  }
  function showNtpAssociations(st) {
    const { peers } = ntpPeers(st);
    const out = ["", "  address         ref clock       st   when   poll reach  delay  offset   disp"];
    peers.forEach((p) => out.push(p.mark + "~" + pad(p.ip, 16) + pad(p.ok ? p.ref : ".INIT.", 16) + String(p.ok ? p.stratum : 16).padStart(2) + (p.ok ? "     12     64   377  1.012   0.214  0.950" : "      -     64     0  0.000   0.000 15937.")));
    out.push(" * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured");
    return out;
  }
  function showNtpStatus(st) {
    const { best } = ntpPeers(st);
    if (!best) return ["Clock is unsynchronized, stratum 16, no reference clock", "nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**10"];
    return ["Clock is synchronized, stratum " + (best.stratum + 1) + ", reference is " + best.ip, "nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**10", "ntp uptime is 150000 (1/100 of seconds), resolution is 4000"];
  }

  function svcIfLines(st, k) {
    const c = st.ifs[k], out = [];
    if (c.nat) out.push(" ip nat " + c.nat);
    if (c.hsrpVersion === 2) out.push(" standby version 2");
    Object.keys(c.standby || {}).map(Number).sort((a, b) => a - b).forEach((g) => {
      const s = c.standby[g];
      if (s.ip) out.push(" standby " + g + " ip " + s.ip);
      if (s.prio != null) out.push(" standby " + g + " priority " + s.prio);
      if (s.preempt) out.push(" standby " + g + " preempt");
      Object.keys(s.track || {}).forEach((n) => out.push(" standby " + g + " track " + n + " decrement " + s.track[n]));
    });
    return out;
  }
  function svcGlobalLines(st) {
    const out = [];
    Object.keys(st.pools).forEach((n) => out.push("ip nat pool " + n + " " + st.pools[n].start + " " + st.pools[n].end + " netmask " + st.pools[n].mask));
    st.natDynamic.forEach((r) => out.push("ip nat inside source list " + r.acl + " " + (r.iface ? "interface " + longIf(r.iface) : "pool " + r.pool) + (r.overload ? " overload" : "")));
    st.natStatic.forEach((r) => out.push("ip nat inside source static " + r.local + " " + r.global));
    if (out.length) out.push("!");
    Object.keys(st.acls).map(Number).sort((a, b) => a - b).forEach((n) => st.acls[n].forEach((e) => out.push("access-list " + n + " " + aclLine(Object.assign({ forRun: true }, e)))));
    if (Object.keys(st.acls).length) out.push("!");
    Object.keys(st.tracks).map(Number).sort((a, b) => a - b).forEach((n) => out.push("track " + n + " " + (st.tracks[n].sla != null ? "ip sla " + st.tracks[n].sla + " " + (st.tracks[n].kind || "reachability") : "interface " + longIf(st.tracks[n].ifk) + " line-protocol"), "!"));
    st.ntp.forEach((ip) => out.push("ntp server " + ip));
    if (st.ntp.length) out.push("!");
    return out;
  }

  function hsrpLogs(st, log) {
    const seen = new Set();
    hsrpGroups(st).forEach((h) => {
      seen.add(h.key);
      const prev = st.hsrpMem[h.key];
      if (prev === h.state) return;
      if (h.state === "Active" || h.state === "Standby") {
        log("%HSRP-5-STATECHANGE: " + longIf(h.k) + " Grp " + h.g + " state " + (prev === "Active" ? "Active" : prev === "Standby" ? "Standby" : "Speak") + " -> " + h.state);
      }
      st.hsrpMem[h.key] = h.state;
    });
    Object.keys(st.hsrpMem).forEach((key) => { if (!seen.has(key)) delete st.hsrpMem[key]; });
  }

  const SVC_DEFS = [
    ["user priv", "show standby", (c) => c.out(showStandby(c.st)), "rt"],
    ["user priv", "show standby brief", (c) => c.out(showStandbyBrief(c.st)), "rt"],
    ["user priv", "show ip nat translations", (c) => c.out(showNatTranslations(c.st)), "rt"],
    ["user priv", "show ip nat statistics", (c) => c.out(showNatStatistics(c.st)), "rt"],
    ["user priv", "show ntp associations", (c) => c.out(showNtpAssociations(c.st)), "rt"],
    ["user priv", "show ntp status", (c) => c.out(showNtpStatus(c.st)), "rt"],

    ["if", "standby <hgrp> ip <ip>", (c) => ospfOnIfs(c, (i) => { i.standby[c.args[0]] = Object.assign(i.standby[c.args[0]] || {}, { ip: c.args[1] }); }), "rt"],
    ["if", "standby <hgrp> priority <hprio>", (c) => ospfOnIfs(c, (i) => { i.standby[c.args[0]] = Object.assign(i.standby[c.args[0]] || {}, { prio: c.args[1] }); }), "rt"],
    ["if", "standby <hgrp> preempt", (c) => ospfOnIfs(c, (i) => { i.standby[c.args[0]] = Object.assign(i.standby[c.args[0]] || {}, { preempt: true }); }), "rt"],
    ["if", "no standby <hgrp> preempt", (c) => ospfOnIfs(c, (i) => { if (i.standby[c.args[0]]) i.standby[c.args[0]].preempt = false; }), "rt"],
    ["if", "no standby <hgrp> priority", (c) => ospfOnIfs(c, (i) => { if (i.standby[c.args[0]]) i.standby[c.args[0]].prio = null; }), "rt"],
    ["if", "no standby <hgrp> ip", (c) => ospfOnIfs(c, (i) => { if (i.standby[c.args[0]]) i.standby[c.args[0]].ip = null; }), "rt"],
    ["if", "no standby <hgrp>", (c) => ospfOnIfs(c, (i) => delete i.standby[c.args[0]]), "rt"],
    ["if", "standby version (1|2)", (c) => ospfOnIfs(c, (i) => (i.hsrpVersion = c.cmd.ctx.endsWith("2") ? 2 : null)), "rt"],
    ["if", "ip nat (inside|outside)", (c) => ospfOnIfs(c, (i) => (i.nat = c.cmd.ctx.split(" ").pop())), "rt"],
    ["if", "no ip nat (inside|outside)", (c) => ospfOnIfs(c, (i) => (i.nat = null)), "rt"],

    ["config", "access-list <acl> (permit|deny) <ip> <wild>", (c) => aclAdd(c, { addr: c.args[1], wild: c.args[2] }), "rt"],
    ["config", "access-list <acl> (permit|deny) host <ip>", (c) => aclAdd(c, { host: c.args[1] }), "rt"],
    ["config", "access-list <acl> (permit|deny) any", (c) => aclAdd(c, { any: true }), "rt"],
    ["config", "no access-list <acl>", (c) => delete c.st.acls[c.args[0]], "rt"],
    ["config", "ip nat pool <word> <ip> <ip> netmask <mask>", (c) => (c.st.pools[c.args[0]] = { start: c.args[1], end: c.args[2], mask: c.args[3] }), "rt"],
    ["config", "no ip nat pool <word>", (c) => delete c.st.pools[c.args[0]], "rt"],
    ["config", "ip nat inside source list <acl> interface <if> overload", (c) => natDyn(c, { iface: c.args[1], overload: true }), "rt"],
    ["config", "ip nat inside source list <acl> interface <if>", (c) => natDyn(c, { iface: c.args[1], overload: false }), "rt"],
    ["config", "ip nat inside source list <acl> pool <word> overload", (c) => natDyn(c, { pool: c.args[1], overload: true }), "rt"],
    ["config", "ip nat inside source list <acl> pool <word>", (c) => natDyn(c, { pool: c.args[1], overload: false }), "rt"],
    ["config", "no ip nat inside source list <acl> <line>", (c) => (c.st.natDynamic = c.st.natDynamic.filter((r) => r.acl !== c.args[0])), "rt"],
    ["config", "ip nat inside source static <ip> <ip>", (c) => {
      c.st.natStatic = c.st.natStatic.filter((r) => r.local !== c.args[0]);
      c.st.natStatic.push({ local: c.args[0], global: c.args[1] });
    }, "rt"],
    ["config", "no ip nat inside source static <ip> <ip>", (c) => (c.st.natStatic = c.st.natStatic.filter((r) => !(r.local === c.args[0] && r.global === c.args[1]))), "rt"],
    ["config", "ntp server <ip>", (c) => { if (!c.st.ntp.includes(c.args[0])) c.st.ntp.push(c.args[0]); }, "rt"],
    ["config", "no ntp server <ip>", (c) => (c.st.ntp = c.st.ntp.filter((x) => x !== c.args[0])), "rt"],
  ];
  function aclAdd(c, entry) {
    const n = c.args[0], list = c.st.acls[n] || (c.st.acls[n] = []);
    list.push(Object.assign({ seq: (list.length + 1) * 10, action: c.cmd.ctx.includes(" deny") ? "deny" : "permit" }, entry));
  }
  function natDyn(c, rule) {
    if (rule.pool && !c.st.pools[rule.pool]) { c.out(["%Pool " + rule.pool + " not found"]); }
    c.st.natDynamic = c.st.natDynamic.filter((r) => r.acl !== c.args[0]);
    c.st.natDynamic.push(Object.assign({ acl: c.args[0] }, rule));
  }
  ROUTER_DEFS.push(...SVC_DEFS);


  // ---------------------------------------------------------------- ルータ: 拡張 ACL・名前付き ACL、ログインの保護
  const PORT_NAMES = { www: 80, telnet: 23, ftp: 21, smtp: 25, domain: 53, pop3: 110, bgp: 179, ntp: 123, snmp: 161, tftp: 69 };
  const PORT_SHOW = { 80: "www", 23: "telnet", 21: "ftp", 25: "smtp", 53: "domain", 110: "pop3", 179: "bgp", 123: "ntp", 161: "snmp", 69: "tftp" };
  // "any" ／ "host A.B.C.D" ／ "A.B.C.D W.X.Y.Z" を読む。読めた単語の数も返す
  function parseAddr(w, i, std) {
    if (w[i] === "any") return { a: { any: true }, n: 1 };
    if (w[i] === "host" && parseIp(w[i + 1])) return { a: { host: parseIp(w[i + 1]) }, n: 2 };
    const ip = parseIp(w[i]);
    if (!ip) return null;
    const wild = parseIp(w[i + 1]);
    if (wild) return { a: { addr: ip, wild }, n: 2 };
    return std ? { a: { host: ip }, n: 1 } : null; // 標準 ACL はアドレスだけなら1台
  }
  function parsePort(w, i) {
    if (w[i] !== "eq") return { p: null, n: 0 };
    const v = w[i + 1];
    const n = /^\d+$/.test(v || "") ? +v : PORT_NAMES[(v || "").toLowerCase()];
    return n >= 0 && n <= 65535 ? { p: n, n: 2 } : null;
  }
  // ACL の1行（permit・deny の後ろ）を読む
  function parseAce(text, ext) {
    const w = text.trim().split(/\s+/).map((x) => x.toLowerCase());
    let i = 0;
    const e = { ext };
    if (ext) {
      if (!["ip", "tcp", "udp", "icmp"].includes(w[i])) return null;
      e.proto = w[i++];
    }
    const s = parseAddr(w, i, !ext);
    if (!s) return null;
    e.src = s.a; i += s.n;
    if (ext) {
      if (e.proto === "tcp" || e.proto === "udp") { const sp = parsePort(w, i); if (!sp) return null; e.sport = sp.p; i += sp.n; }
      const d = parseAddr(w, i, false);
      if (!d) return null;
      e.dst = d.a; i += d.n;
      if (e.proto === "tcp" || e.proto === "udp") { const dp = parsePort(w, i); if (!dp) return null; e.dport = dp.p; i += dp.n; }
      if (e.proto === "icmp" && /^(echo|echo-reply)$/.test(w[i] || "")) e.icmp = w[i++];
    }
    if (w[i] === "log") { e.log = true; i++; }
    return i === w.length ? e : null;
  }
  const addrHit = (a, ip) => a.any || (a.host ? a.host === ip : wildMatch(ip, a.addr, a.wild));
  const addrText = (a) => (a.any ? "any" : a.host ? "host " + a.host : a.addr + " " + a.wild);
  const portText = (p) => (p == null ? "" : " eq " + (PORT_SHOW[p] || p));
  function aceText(e) {
    if (e.remark != null) return "remark " + e.remark;
    if (!e.ext) return e.action + " " + (e.src.any ? "any" : e.src.host ? (e.forRun ? "host " : "") + e.src.host : e.src.addr + (e.forRun ? " " : ", wildcard bits ") + e.src.wild) + (e.log ? " log" : "");
    return e.action + " " + e.proto + " " + addrText(e.src) + portText(e.sport) + " " + addrText(e.dst) + portText(e.dport) + (e.icmp ? " " + e.icmp : "") + (e.log ? " log" : "");
  }
  // ACL を探す（番号の標準 ACL は NAT と同じ st.acls、それ以外は st.xacls）
  function findAcl(st, name) {
    if (st.xacls[name]) return st.xacls[name];
    if (st.acls[name]) return { type: "standard", entries: st.acls[name].map((e) => ({ ext: false, action: e.action, src: e.any ? { any: true } : e.host ? { host: e.host } : { addr: e.addr, wild: e.wild }, seq: e.seq })) };
    return null;
  }
  // パケットを ACL に当てはめる。ACL が無ければ通す（IOS と同じ）。最後は見えない deny
  function aclEval(st, name, pkt) {
    const acl = findAcl(st, name);
    if (!acl) return { permit: true };
    for (let i = 0; i < acl.entries.length; i++) {
      const e = acl.entries[i];
      if (e.remark != null) continue;
      if (!addrHit(e.src, pkt.src)) continue;
      if (e.ext) {
        if (e.proto !== "ip" && e.proto !== pkt.proto) continue;
        if (!addrHit(e.dst, pkt.dst)) continue;
        if (e.dport != null && e.dport !== pkt.dport) continue;
      }
      return { permit: e.action === "permit", seq: e.seq, name };
    }
    return { permit: false, implicit: true, name };
  }
  // ログインできるか（line vty の設定、SSH の準備、access-class）
  function vtyLogin(st, f) {
    const L = st.lines.vty;
    const allowed = L.transport == null ? ["telnet", "ssh"] : L.transport;
    if (!allowed.includes(f.proto)) return { ok: false, why: "transport input で許可されていない" };
    if (f.proto === "ssh" && !(st.rsaBits && st.domain)) return { ok: false, why: "SSH の準備（RSA の鍵）ができていない" };
    if (f.proto === "ssh" && st.sshVer !== 2 && f.v2) return { ok: false, why: "SSH v2 になっていない" };
    if (L.login === "local") { if (!Object.keys(st.users).length) return { ok: false, why: "ユーザがいない" }; return { ok: true }; }
    if (L.login === "line" && L.password) return f.proto === "ssh" ? { ok: false, why: "SSH にはユーザ名が要る（login local）" } : { ok: true };
    return { ok: false, why: "ログインの方法（login local など）が決まっていない" };
  }
  // 演習の通信（lab.flows）が通るか。インタフェースの ACL（in と out）と、機器へのログインを見る
  function flowResults(st, flows) {
    return (flows || []).map((f) => {
      const hits = [];
      const step = (aclName, pkt) => { if (!aclName) return true; const r = aclEval(st, aclName, pkt); hits.push(r); return r.permit; };
      const pkt = { src: f.src, dst: f.dst || "vty", proto: f.vty ? "tcp" : f.proto, dport: f.vty ? (f.proto === "ssh" ? 22 : 23) : f.dport };
      const inIf = st.ifs[f.from];
      if (!inIf || !linkUp(st, f.from)) return { f, ok: false, why: "インタフェースが動いていない", hits };
      if (!step(inIf.aclIn, pkt)) return { f, ok: false, why: f.from + " の in の ACL（" + inIf.aclIn + "）で止められた", hits };
      if (f.cp) { const r = coppEval(st, f); return { f, ok: r.ok, why: r.why, note: r.note, hits }; }
      if (f.vty) {
        const L = st.lines.vty;
        if (L.acl && !step(L.acl, pkt)) return { f, ok: false, why: "access-class（" + L.acl + "）で止められた", hits };
        const r = vtyLogin(st, f);
        return { f, ok: r.ok, why: r.why, hits };
      }
      const outIf = st.ifs[f.to];
      if (!outIf || !linkUp(st, f.to)) return { f, ok: false, why: "インタフェースが動いていない", hits };
      if (!step(outIf.aclOut, pkt)) return { f, ok: false, why: f.to + " の out の ACL（" + outIf.aclOut + "）で止められた", hits };
      return { f, ok: true, hits };
    });
  }
  const flowOk = (st, name) => { const r = flowResults(st, st.flows).find((x) => x.f.name === name); return !!r && r.ok; };

  function aclMatches(st) {
    const m = {};
    flowResults(st, st.flows).forEach((r) => r.hits.forEach((h) => { if (h.seq != null) { const k = h.name + "|" + h.seq; m[k] = (m[k] || 0) + 5; } }));
    return m;
  }
  function showAllAcls(st) {
    const out = [];
    const m = aclMatches(st);
    // NAT で使っている標準 ACL は、変換された端末の数も matches に足す
    const natRows = natTranslations(st);
    Object.keys(st.acls).forEach((n) => st.acls[n].forEach((e) => {
      const hits = natRows.filter((r) => r.host && (e.any || (e.host ? e.host === r.host : wildMatch(r.host, e.addr, e.wild)))).length;
      if (hits) m[n + "|" + e.seq] = (m[n + "|" + e.seq] || 0) + hits;
    }));
    const names = [...new Set(Object.keys(st.acls).concat(Object.keys(st.xacls)))].sort((a, b) => (isNaN(a) || isNaN(b) ? String(a).localeCompare(String(b)) : a - b));
    names.forEach((n) => {
      const acl = findAcl(st, n);
      out.push((acl.type === "extended" ? "Extended" : "Standard") + " IP access list " + n);
      acl.entries.forEach((e) => {
        if (e.remark != null) return;
        const hit = m[n + "|" + e.seq] || 0;
        out.push("    " + e.seq + " " + aceText(e) + (hit ? " (" + hit + " matches)" : ""));
      });
    });
    return out;
  }
  function showIpInt(st, k) {
    const c = st.ifs[k];
    if (!c) return ["%Invalid interface type and number"];
    const up = linkUp(st, k);
    const out = [longIf(k) + " is " + (c.shut ? "administratively down" : up ? "up" : "down") + ", line protocol is " + (up ? "up" : "down")];
    if (c.ip) out.push("  Internet address is " + c.ip.addr + "/" + ifLen(c), "  Broadcast address is 255.255.255.255", "  MTU is 1500 bytes");
    else out.push("  Internet protocol processing disabled");
    out.push("  Outgoing Common access list is not set", "  Outgoing access list is " + (c.aclOut || "not set"), "  Inbound Common access list is not set", "  Inbound  access list is " + (c.aclIn || "not set"));
    return out;
  }
  function showIpSsh(st) {
    if (!st.rsaBits || !st.domain) return ["SSH Disabled - version 1.99", "%Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2)."];
    return ["SSH Enabled - version " + (st.sshVer === 2 ? "2.0" : "1.99"), "Authentication methods:publickey,keyboard-interactive,password", "Authentication timeout: 120 secs; Authentication retries: 3"];
  }
  const fakeHash = (s) => "$9$" + Buffer_like(s);
  function Buffer_like(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h.toString(36) + "Xq7mKcPz2Lw" + (h % 97).toString(36); }
  function secureHeadLines(st) {
    const out = [];
    if (st.pwEncrypt) out.push("service password-encryption");
    if (st.enableSecret) out.push("enable secret 9 " + fakeHash(st.enableSecret));
    if (st.aaa) out.push("aaa new-model");
    Object.keys(st.users).forEach((u) => out.push("username " + u + (st.users[u].priv != null ? " privilege " + st.users[u].priv : "") + " secret 9 " + fakeHash(st.users[u].secret)));
    if (st.domain) out.push("ip domain name " + st.domain);
    if (st.sshVer === 2) out.push("ip ssh version 2");
    if (out.length) out.push("!");
    return out;
  }
  function secureAclLines(st) {
    const out = [];
    Object.keys(st.xacls).forEach((n) => {
      const a = st.xacls[n];
      if (/^\d+$/.test(n)) a.entries.forEach((e) => out.push("access-list " + n + " " + aceText(Object.assign({ forRun: true }, e))));
      else { out.push("ip access-list " + a.type + " " + n); a.entries.forEach((e) => out.push(" " + e.seq + " " + aceText(Object.assign({ forRun: true }, e)))); }
    });
    if (Object.keys(st.xacls).length) out.push("!");
    return out;
  }
  function secureLineLines(st) {
    const out = [];
    [["con", "line con 0"], ["vty", "line vty 0 4"]].forEach(([k, head]) => {
      const L = st.lines[k];
      out.push(head);
      if (L.acl) out.push(" access-class " + L.acl + " in");
      if (L.password) out.push(" password " + (st.pwEncrypt ? "7 0822455D0A16" : L.password));
      if (L.login === "local") out.push(" login local");
      else if (L.login === "line") out.push(" login");
      if (L.transport) out.push(" transport input " + (L.transport.length === 2 ? "telnet ssh" : L.transport[0] || "none"));
    });
    out.push("!");
    return out;
  }
  function aclAddX(c, name, type, text, seq) {
    const st = c.st;
    if (!st.xacls[name]) st.xacls[name] = { type, entries: [] };
    const acl = st.xacls[name];
    const rm = text.match(/^remark\s+(.*)$/i);
    if (rm) { acl.entries.push({ remark: rm[1], seq: (acl.entries.length ? Math.max(...acl.entries.map((x) => x.seq)) : 0) + 10 }); return true; }
    const m = text.match(/^(permit|deny)\s+(.*)$/i);
    if (!m) return false;
    const e = parseAce(m[2], acl.type === "extended");
    if (!e) return false;
    e.action = m[1].toLowerCase();
    e.seq = seq != null ? seq : (acl.entries.length ? Math.max(...acl.entries.map((x) => x.seq)) : 0) + 10;
    acl.entries = acl.entries.filter((x) => x.seq !== e.seq).concat([e]).sort((a, b) => a.seq - b.seq);
    return true;
  }
  const badAce = (c) => c.out(["% Invalid input detected（この形の行は演習では読めない。例: permit tcp any host 10.0.0.100 eq www）"]);

  const SECURE_DEFS = [
    ["user priv", "show access-lists", (c) => c.out(showAllAcls(c.st)), "rt"],
    ["user priv", "show ip access-lists", (c) => c.out(showAllAcls(c.st)), "rt"],
    ["user priv", "show ip interface <if>", (c) => c.out(showIpInt(c.st, c.args[0])), "rt"],
    ["user priv", "show ip ssh", (c) => c.out(showIpSsh(c.st)), "rt"],

    ["config", "access-list <xacl> <line>", (c) => { if (!aclAddX(c, String(c.args[0]), "extended", c.args[1])) badAce(c); }, "rt"],
    ["config", "access-list <acl> remark <line>", () => {}, "rt"],
    ["config", "ip access-list (standard|extended) <word>", (c) => {
      const type = c.cmd.ctx.includes("extended") ? "extended" : "standard", n = c.args[0];
      if (st_hasConflict(c.st, n, type)) { c.out(["% A named " + (type === "extended" ? "standard" : "extended") + " IP access list with this name already exists"]); return; }
      if (!c.st.xacls[n]) c.st.xacls[n] = { type, entries: [] };
      c.st.mode = type === "extended" ? "nacle" : "nacls"; c.st.ctx = n;
    }, "rt"],
    ["config", "no ip access-list (standard|extended) <word>", (c) => delete c.st.xacls[c.args[0]], "rt"],
    ["config", "no access-list <xacl>", (c) => delete c.st.xacls[String(c.args[0])], "rt"],
    ["nacls nacle", "(permit|deny) <line>", (c) => { if (!aclAddX(c, c.st.ctx, null, c.cmd.ctx.split(" ")[0] + " " + c.args[0])) badAce(c); }, "rt"],
    ["nacls nacle", "<aseq> (permit|deny) <line>", (c) => { if (!aclAddX(c, c.st.ctx, null, c.cmd.ctx.split(" ")[1] + " " + c.args[1], c.args[0])) badAce(c); }, "rt"],
    ["nacls nacle", "no <aseq>", (c) => { const a = c.st.xacls[c.st.ctx]; a.entries = a.entries.filter((e) => e.seq !== c.args[0]); }, "rt"],
    ["nacls nacle", "remark <line>", (c) => { const a = c.st.xacls[c.st.ctx]; a.entries.push({ remark: c.args[0], seq: (a.entries.length ? Math.max(...a.entries.map((x) => x.seq)) : 0) + 10 }); }, "rt"],
    ["if", "ip access-group <aclref> (in|out)", (c) => ospfOnIfs(c, (i) => (c.cmd.ctx.endsWith("in") ? (i.aclIn = c.args[0]) : (i.aclOut = c.args[0]))), "rt"],
    ["if", "no ip access-group <aclref> (in|out)", (c) => ospfOnIfs(c, (i) => (c.cmd.ctx.endsWith("in") ? (i.aclIn = null) : (i.aclOut = null))), "rt"],

    ["config", "line vty <num> <num>", (c) => { c.st.mode = "line"; c.st.ctx = "vty"; }, "rt"],
    ["config", "line console 0", (c) => { c.st.mode = "line"; c.st.ctx = "con"; }, "rt"],
    ["line", "transport input (ssh|telnet|all|none)", (c) => { const v = c.cmd.ctx.split(" ").pop(); c.st.lines[c.st.ctx].transport = v === "all" ? ["telnet", "ssh"] : v === "none" ? [] : [v]; }, "rt"],
    ["line", "transport input (telnet ssh|ssh telnet)", (c) => (c.st.lines[c.st.ctx].transport = ["telnet", "ssh"]), "rt"],
    ["line", "login local", (c) => (c.st.lines[c.st.ctx].login = "local"), "rt"],
    ["line", "login", (c) => (c.st.lines[c.st.ctx].login = "line"), "rt"],
    ["line", "no login", (c) => (c.st.lines[c.st.ctx].login = null), "rt"],
    ["line", "password <word>", (c) => (c.st.lines[c.st.ctx].password = c.args[0]), "rt"],
    ["line", "access-class <aclref> in", (c) => (c.st.lines[c.st.ctx].acl = c.args[0]), "rt"],
    ["line", "no access-class <aclref> in", (c) => (c.st.lines[c.st.ctx].acl = null), "rt"],
    ["line", "exec-timeout <num> <num>", () => {}, "rt"],

    ["config", "enable secret <word>", (c) => (c.st.enableSecret = c.args[0]), "rt"],
    ["config", "username <word> secret <word>", (c) => (c.st.users[c.args[0]] = { secret: c.args[1] }), "rt"],
    ["config", "username <word> privilege <num> secret <word>", (c) => (c.st.users[c.args[0]] = { secret: c.args[2], priv: c.args[1] }), "rt"],
    ["config", "no username <word>", (c) => delete c.st.users[c.args[0]], "rt"],
    ["config", "ip domain-name <word>", (c) => (c.st.domain = c.args[0]), "rt"],
    ["config", "ip domain name <word>", (c) => (c.st.domain = c.args[0]), "rt"],
    ["config", "crypto key generate rsa modulus <num>", (c) => rsaGen(c, c.args[0]), "rt"],
    ["config", "crypto key generate rsa", (c) => rsaGen(c, 1024), "rt"],
    ["config", "ip ssh version 2", (c) => (c.st.sshVer = 2), "rt"],
    ["config", "no ip ssh version", (c) => (c.st.sshVer = null), "rt"],
    ["config", "service password-encryption", (c) => (c.st.pwEncrypt = true), "rt"],
    ["config", "aaa new-model", (c) => (c.st.aaa = true), "rt"],
  ];
  function st_hasConflict(st, n, type) { return !!st.xacls[n] && st.xacls[n].type !== type; }
  function rsaGen(c, bits) {
    if (!c.st.domain) { c.out(["% Please define a domain-name first."]); return; }
    if (bits < 360 || bits > 4096) { c.out(["% Modulus must be between 360 and 4096"]); return; }
    c.out(["The name for the keys will be: " + c.st.host + "." + c.st.domain, "", "% The key modulus size is " + bits + " bits", "% Generating " + bits + " bit RSA keys, keys will be non-exportable...", "[OK] (elapsed time was 1 seconds)"]);
    c.st.rsaBits = bits;
    c.log("%SSH-5-ENABLED: SSH 1.99 has been enabled");
  }
  ROUTER_DEFS.push(...SECURE_DEFS);


  // ---------------------------------------------------------------- ルータ: 静的経路・GRE トンネル・VRF
  // トンネルの送信元のアドレス（インタフェース名か IP アドレス）
  function tunSrcIp(st, c) {
    if (!c.tun || !c.tun.src) return null;
    if (parseIp(c.tun.src)) return c.tun.src;
    const s = st.ifs[c.tun.src];
    return s && s.ip && !s.vrf && linkUp(st, c.tun.src) ? s.ip.addr : null;
  }
  // トンネルの宛先に、トンネル以外の道（直結と静的経路）で届くか
  function underlayReach(st, ip) {
    const conn = Object.keys(st.ifs).filter((k) => !k.startsWith("Tu") && st.ifs[k].ip && !st.ifs[k].vrf && linkUp(st, k));
    if (conn.some((k) => inNet(ip, netOf(st.ifs[k].ip.addr, ifLen(st.ifs[k])), ifLen(st.ifs[k])))) return true;
    return st.statics.some((r) => inNet(ip, r.net, r.len) && (r.ifk ? linkUp(st, r.ifk) : conn.some((k) => inNet(r.nh, netOf(st.ifs[k].ip.addr, ifLen(st.ifs[k])), ifLen(st.ifs[k])))));
  }
  function tunnelUp(st, k) {
    const c = st.ifs[k];
    if (!c || c.shut || !c.tun || !c.tun.dst || c.recur) return false;
    return !!tunSrcIp(st, c) && underlayReach(st, c.tun.dst);
  }
  // 静的経路（次のホップが直結のネットワークにあるときだけ載る）
  function staticRoutes(st) {
    const conn = connectedRoutes(st).filter((r) => r.code === "C");
    const out = [];
    st.statics.forEach((s) => {
      if (s.track != null && !(st.tracks[s.track] && trackUp(st, s.track))) return;
      if (s.ifk) { if (linkUp(st, s.ifk)) out.push({ code: "S", net: s.net, len: s.len, ad: s.ad || 1, metric: 0, ifk: s.ifk }); return; }
      const hit = conn.find((r) => inNet(s.nh, r.net, r.len));
      if (hit) out.push({ code: "S", net: s.net, len: s.len, ad: s.ad || 1, metric: 0, via: [{ ip: s.nh }] });
    });
    return out;
  }
  // VRF ごとのルーティングテーブル（いまは直結だけ）
  function vrfRib(st, vrf) {
    const out = [];
    Object.keys(st.ifs).forEach((k) => {
      const c = st.ifs[k];
      if (c.vrf !== vrf || !c.ip || !linkUp(st, k)) return;
      const len = ifLen(c);
      out.push({ code: "C", net: netOf(c.ip.addr, len), len, ad: 0, metric: 0, ifk: k });
      if (len < 32) out.push({ code: "L", net: c.ip.addr, len: 32, ad: 0, metric: 0, ifk: k });
    });
    return out.sort((a, b) => ip2n(a.net) - ip2n(b.net) || a.len - b.len);
  }
  function pingVrf(st, vrf, ip) {
    const r = vrfRib(st, vrf).filter((x) => inNet(ip, x.net, x.len)).sort((a, b) => b.len - a.len)[0];
    const local = Object.values(st.ifs).some((c) => c.vrf === vrf && c.ip && c.ip.addr === ip);
    const ok = local || (!!r && !!st.links[r.ifk] && (st.links[r.ifk].hosts || []).includes(ip));
    return ["Type escape sequence to abort.", "Sending 5, 100-byte ICMP Echos to " + ip + ", timeout is 2 seconds:", ok ? "!!!!!" : ".....",
      ok ? "Success rate is 100 percent (5/5), round-trip min/avg/max = 1/1/2 ms" : "Success rate is 0 percent (0/5)"];
  }
  function showVrf(st, legacy) {
    const out = [legacy ? "  Name                             Default RD            Interfaces" : "  Name                             Default RD            Protocols   Interfaces"];
    Object.keys(st.vrfs).sort().forEach((n) => {
      const v = st.vrfs[n];
      const ifs = Object.keys(st.ifs).sort(ifSortBrief).filter((k) => st.ifs[k].vrf === n);
      out.push("  " + pad(n, 33) + pad(v.rd || "<not set>", 22) + (legacy ? "" : pad(v.af ? "ipv4" : "", 12)) + (ifs[0] || ""));
      ifs.slice(1).forEach((k) => out.push(" ".repeat(legacy ? 57 : 69) + k));
    });
    return out;
  }
  function virtHeadLines(st) {
    const out = [];
    Object.keys(st.vrfs).sort().forEach((n) => {
      const v = st.vrfs[n];
      if (v.legacy) { out.push("ip vrf " + n); if (v.rd) out.push(" rd " + v.rd); out.push("!"); return; }
      out.push("vrf definition " + n);
      if (v.desc) out.push(" description " + v.desc);
      if (v.rd) out.push(" rd " + v.rd);
      if (v.af) out.push(" !", " address-family ipv4", " exit-address-family");
      out.push("!");
    });
    return out;
  }
  function virtTailLines(st) {
    const out = st.statics.map((r) => "ip route " + r.net + " " + lenMask(r.len) + " " + (r.ifk ? longIf(r.ifk) : r.nh) + (r.ad ? " " + r.ad : "") + (r.track != null ? " track " + r.track : ""));
    if (out.length) out.push("!");
    return out;
  }
  function tunIfLines(st, k) {
    const c = st.ifs[k], out = [];
    if (c.ipMtu) out.push(" ip mtu " + c.ipMtu);
    if (c.mss) out.push(" ip tcp adjust-mss " + c.mss);
    if (c.tun) {
      if (c.tun.src) out.push(" tunnel source " + (parseIp(c.tun.src) ? c.tun.src : longIf(c.tun.src)));
      if (c.tun.dst) out.push(" tunnel destination " + c.tun.dst);
      if (c.tun.prot) out.push(" tunnel protection ipsec profile " + c.tun.prot);
    }
    return out;
  }
  // ワールド: トンネルの両端（宛先と送信元が互いに合っていて、どちらも up）を、つながっている機器として扱う
  function tunnelPairs(w) {
    const out = [];
    const rts = w.names.filter((n) => w.devs[n].dev === "rt");
    rts.forEach((a, i) => rts.slice(i + 1).forEach((b) => {
      const A = w.devs[a], B = w.devs[b];
      Object.keys(A.ifs).filter((k) => k.startsWith("Tu")).forEach((ka) => Object.keys(B.ifs).filter((k) => k.startsWith("Tu")).forEach((kb) => {
        const ca = A.ifs[ka], cb = B.ifs[kb];
        if (!tunnelUp(A, ka) || !tunnelUp(B, kb)) return;
        if (ca.tun.dst === tunSrcIp(B, cb) && cb.tun.dst === tunSrcIp(A, ca)) out.push([a, ka, b, kb]);
      }));
    }));
    return out;
  }
  function virtLogs(st, log) {
    Object.keys(st.ifs).filter((k) => k.startsWith("Tu")).forEach((k) => {
      const c = st.ifs[k];
      const rk = "recur:" + k;
      if (c.recur && !st.warned.has(rk)) { log("%TUN-5-RECURDOWN: " + longIf(k) + " temporarily disabled due to recursive routing"); st.warned.add(rk); }
      if (!c.recur) st.warned.delete(rk);
      const up = linkUp(st, k), uk = "tunup:" + k, was = st.warned.has(uk);
      if (up !== was) {
        log("%LINEPROTO-5-UPDOWN: Line protocol on Interface " + longIf(k) + ", changed state to " + (up ? "up" : "down"));
        if (up) st.warned.add(uk); else st.warned.delete(uk);
      }
    });
  }

  const VIRT_DEFS = [
    ["config", "ip route <ip> <mask> <ip>", (c) => addStatic(c, { nh: c.args[2] }), "rt"],
    ["config", "ip route <ip> <mask> <if>", (c) => addStatic(c, { ifk: c.args[2] }), "rt"],
    ["config", "no ip route <ip> <mask> <line>", (c) => {
      const len = maskLen(c.args[1]), first = c.args[2].trim().split(/\s+/)[0], nh = parseIp(first), ifk = nh ? null : parseIf(first);
      c.st.statics = c.st.statics.filter((r) => !(r.net === netOf(c.args[0], len) && r.len === len && (nh ? r.nh === nh : ifk ? r.ifk === ifk : true)));
    }, "rt"],
    ["config", "no ip route <ip> <mask>", (c) => { const len = maskLen(c.args[1]); c.st.statics = c.st.statics.filter((r) => !(r.net === netOf(c.args[0], len) && r.len === len)); }, "rt"],
    ["if", "tunnel source <if>", (c) => ospfOnIfs(c, (i) => { i.tun = i.tun || {}; i.tun.src = c.args[0]; }), "rt"],
    ["if", "tunnel source <ip>", (c) => ospfOnIfs(c, (i) => { i.tun = i.tun || {}; i.tun.src = c.args[0]; }), "rt"],
    ["if", "tunnel destination <ip>", (c) => ospfOnIfs(c, (i) => { i.tun = i.tun || {}; i.tun.dst = c.args[0]; }), "rt"],
    ["if", "no tunnel source", (c) => ospfOnIfs(c, (i) => { if (i.tun) i.tun.src = null; }), "rt"],
    ["if", "no tunnel destination", (c) => ospfOnIfs(c, (i) => { if (i.tun) i.tun.dst = null; }), "rt"],
    ["if", "tunnel mode gre ip", () => {}, "rt"],
    ["if", "tunnel protection ipsec profile <word>", (c) => ospfOnIfs(c, (i) => { i.tun = i.tun || {}; i.tun.prot = c.args[0]; }), "rt"],
    ["if", "ip mtu <num>", (c) => ospfOnIfs(c, (i) => (i.ipMtu = c.args[0])), "rt"],
    ["if", "ip tcp adjust-mss <num>", (c) => ospfOnIfs(c, (i) => (i.mss = c.args[0])), "rt"],
    ["config", "vrf definition <word>", (c) => { if (!c.st.vrfs[c.args[0]]) c.st.vrfs[c.args[0]] = { rd: null, af: false, desc: "" }; c.st.mode = "vrfdef"; c.st.ctx = c.args[0]; }, "rt"],
    ["config", "ip vrf <word>", (c) => { if (!c.st.vrfs[c.args[0]]) c.st.vrfs[c.args[0]] = { rd: null, af: true, legacy: true }; c.st.mode = "ipvrf"; c.st.ctx = c.args[0]; }, "rt"],
    ["config", "no vrf definition <word>", (c) => removeVrf(c), "rt"],
    ["config", "no ip vrf <word>", (c) => removeVrf(c), "rt"],
    ["vrfdef ipvrf", "rd <rd>", (c) => (c.st.vrfs[c.st.ctx].rd = c.args[0]), "rt"],
    ["vrfdef", "description <line>", (c) => (c.st.vrfs[c.st.ctx].desc = c.args[0]), "rt"],
    ["vrfdef", "address-family ipv4", (c) => { c.st.vrfs[c.st.ctx].af = true; c.st.mode = "vrfaf"; }, "rt"],
    ["vrfaf", "exit-address-family", (c) => (c.st.mode = "vrfdef"), "rt"],
    ["vrfaf", "exit", (c) => (c.st.mode = "vrfdef"), "rt"],
    ["if", "vrf forwarding <word>", (c) => setVrf(c, c.args[0]), "rt"],
    ["if", "ip vrf forwarding <word>", (c) => setVrf(c, c.args[0]), "rt"],
    ["if", "no vrf forwarding <word>", (c) => setVrf(c, null), "rt"],
    ["if", "no ip vrf forwarding <word>", (c) => setVrf(c, null), "rt"],
    ["user priv", "show vrf", (c) => c.out(showVrf(c.st)), "rt"],
    ["user priv", "show ip vrf", (c) => c.out(showVrf(c.st, true)), "rt"],
    ["user priv", "show ip route vrf <word>", (c) => c.out(c.st.vrfs[c.args[0]] ? showIpRoute(c.st, null, c.args[0]) : ["% IP routing table " + c.args[0] + " does not exist"]), "rt"],
    ["user priv", "ping vrf <word> <ip>", (c) => c.out(c.st.vrfs[c.args[0]] ? pingVrf(c.st, c.args[0], c.args[1]) : ["% VRF " + c.args[0] + " does not have a usable source address"]), "rt"],
  ];
  function addStatic(c, x) {
    const len = maskLen(c.args[1]);
    if (len == null) { c.out(["%Inconsistent address and mask"]); return; }
    const net = netOf(c.args[0], len);
    c.st.statics = c.st.statics.filter((r) => !(r.net === net && r.len === len && r.nh === x.nh && r.ifk === x.ifk));
    c.st.statics.push(Object.assign({ net, len }, x));
  }
  function setVrf(c, name) {
    if (name && !c.st.vrfs[name]) { c.out(["% VRF " + name + " not configured."]); return; }
    c.st.ctx.forEach((k) => {
      const i = c.st.ifs[k];
      const old = i.vrf;
      if ((old || null) === (name || null)) return;
      if (i.ip) c.out(["% Interface " + longIf(k) + " IPv4 disabled and address(es) removed due to " + (name ? "enabling VRF " + name : "disabling VRF " + old)]);
      i.ip = null;
      i.vrf = name;
    });
  }
  function removeVrf(c) {
    const n = c.args[0];
    Object.keys(c.st.ifs).forEach((k) => { if (c.st.ifs[k].vrf === n) { c.st.ifs[k].vrf = null; c.st.ifs[k].ip = null; } });
    delete c.st.vrfs[n];
  }
  ROUTER_DEFS.push(...VIRT_DEFS);

  // ---------------------------------------------------------------- ルータ: EIGRP（クラシックモード）
  // 帯域幅（kbps）と遅延（マイクロ秒）。bandwidth・delay を設定していればその値
  const eBw = (st, k) => st.ifs[k].bw || (k.startsWith("Lo") ? 8000000 : k.startsWith("Tu") ? 100 : 1000000);
  const eDly = (st, k) => (st.ifs[k].dly != null ? st.ifs[k].dly * 10 : k.startsWith("Lo") ? 5000 : k.startsWith("Tu") ? 50000 : 10);
  // メトリック = 256 ×（10^7 ÷ 経路でいちばん小さい帯域幅 ＋ 遅延の合計 ÷ 10）
  const eMetric = (bw, dly) => 256 * (Math.floor(1e7 / bw) + Math.floor(dly / 10));
  function newEigrp(asn) {
    return { asn, cfgRid: null, networks: [], passive: [], nonPassive: [], passiveDefault: false, autoSum: false };
  }
  const eigrpRid = (st) => st.eigrp.cfgRid || ridCandidate(st) || "0.0.0.0";
  function eigrpOn(st, k) {
    const c = st.ifs[k], e = st.eigrp;
    if (!e || !c || !c.ip || c.vrf || !linkUp(st, k)) return false;
    return e.networks.some((n) => wildMatch(c.ip.addr, n.addr, n.wild));
  }
  function eigrpPassive(st, k) {
    const e = st.eigrp;
    return e.passiveDefault ? !e.nonPassive.includes(k) : e.passive.includes(k);
  }
  const eigrpIfs = (st) => Object.keys(st.ifs).sort(ifSortRun).filter((k) => eigrpOn(st, k));
  // 自分のネットワーク（network に入ったインタフェースの直結。passive のインタフェースも経路としては流す）
  function eigrpOwn(st) {
    return eigrpIfs(st).map((k) => { const c = st.ifs[k], len = ifLen(c); return { net: netOf(c.ip.addr, len), len, bw: eBw(st, k), dly: eDly(st, k), ifk: k }; });
  }
  function eigrpNbrs(st) {
    const out = [];
    if (!st.eigrp) return out;
    Object.keys(st.links).sort(ifSortBrief).forEach((k) => {
      const p = st.links[k].eigrp;
      if (!p || !eigrpOn(st, k) || eigrpPassive(st, k)) return;
      const c = st.ifs[k], len = ifLen(c);
      let fail = null;
      if (p.asn !== st.eigrp.asn) fail = "as"; // AS 番号が違うと hello を無視する
      else if (!inNet(p.ip, netOf(c.ip.addr, len), len)) fail = "subnet";
      out.push({ k, p, fail, up: !fail });
    });
    return out;
  }
  // トポロジテーブル: 宛先ごとに、隣ごとの FD（自分からの距離）と RD（隣が知らせてきた距離）
  function eigrpTopo(st) {
    if (!st.eigrp) return [];
    const map = new Map();
    const add = (x) => { const key = x.net + "/" + x.len; if (!map.has(key)) map.set(key, { net: x.net, len: x.len, paths: [] }); map.get(key).paths.push(x); };
    eigrpOwn(st).forEach((r) => add({ net: r.net, len: r.len, conn: true, ifk: r.ifk, fd: eMetric(r.bw, r.dly), rd: 0, bw: r.bw, dly: r.dly }));
    eigrpNbrs(st).filter((n) => n.up).forEach((n) => (n.p.routes || []).forEach((r) => {
      const bw = Math.min(r.bw, eBw(st, n.k)), dly = r.dly + eDly(st, n.k);
      add({ net: r.net, len: r.len, ip: n.p.ip, ifk: n.k, fd: eMetric(bw, dly), rd: eMetric(r.bw, r.dly), bw, dly });
    }));
    return [...map.values()].map((t) => {
      const conn = t.paths.find((p) => p.conn);
      const fd = conn ? conn.fd : Math.min(...t.paths.map((p) => p.fd));
      const succ = conn ? [conn] : t.paths.filter((p) => p.fd === fd);
      const fs = conn ? [] : t.paths.filter((p) => p.fd !== fd && p.rd < fd); // フィージブルサクセサ: RD ＜ サクセサの FD
      return Object.assign(t, { fd, succ, fs });
    }).sort((a, b) => ip2n(a.net) - ip2n(b.net) || a.len - b.len);
  }
  function eigrpRoutes(st) {
    return eigrpTopo(st).filter((t) => !t.succ[0].conn)
      .map((t) => ({ code: "D", net: t.net, len: t.len, ad: 90, metric: t.fd, via: t.succ.map((p) => ({ ip: p.ip, ifk: p.ifk })), bw: t.succ[0].bw, dly: t.succ[0].dly }));
  }
  // network の書き方: クラスフル（10.0.0.0）とワイルドカード付き
  const wildLen = (wild) => maskLen(n2ip(2 ** 32 - 1 - ip2n(wild)));
  const eNetText = (n) => (n.classful ? n.addr : n.addr + " " + n.wild);
  function eNet(c, addr, wild) {
    const e = c.st.eigrp;
    const classful = wild == null;
    const w = classful ? lenMask(classfulLen(addr)).replace(/\d+/g, (x) => 255 - +x) : wild;
    const a = n2ip((ip2n(addr) & ~ip2n(w)) >>> 0);
    if (!e.networks.some((n) => n.addr === a && n.wild === w)) e.networks.push({ addr: a, wild: w, classful });
  }
  function eNetDel(c, addr, wild) {
    const e = c.st.eigrp;
    const w = wild == null ? lenMask(classfulLen(addr)).replace(/\d+/g, (x) => 255 - +x) : wild;
    const a = n2ip((ip2n(addr) & ~ip2n(w)) >>> 0);
    const i = e.networks.findIndex((n) => n.addr === a && n.wild === w);
    if (i < 0) { c.out(["%EIGRP: Network " + addr + " not configured"]); return; }
    e.networks.splice(i, 1);
  }

  function showEigrpNbr(st) {
    if (!st.eigrp) return [];
    const out = ["EIGRP-IPv4 Neighbors for AS(" + st.eigrp.asn + ")",
      "H   Address                 Interface              Hold Uptime   SRTT   RTO  Q  Seq",
      "                                                   (sec)         (ms)       Cnt Num"];
    eigrpNbrs(st).filter((n) => n.up).forEach((n, i) =>
      out.push(pad(i, 4) + pad(n.p.ip, 24) + pad(n.k, 23) + String(11 + (i % 3)).padStart(4) + " " + pad(age(st, "eigrp" + n.k + n.p.ip), 9) + String(1).padStart(4) + String(100).padStart(6) + "  0  " + (4 + i)));
    return out;
  }
  function showEigrpTopo(st, all) {
    if (!st.eigrp) return [];
    const out = ["EIGRP-IPv4 Topology Table for AS(" + st.eigrp.asn + ")/ID(" + eigrpRid(st) + ")",
      "Codes: P - Passive, A - Active, U - Update, Q - Query, R - Reply,", "       r - reply Status, s - sia Status", ""];
    eigrpTopo(st).forEach((t) => {
      out.push("P " + t.net + "/" + t.len + ", " + t.succ.length + " successors, FD is " + t.fd);
      const shown = all ? t.paths.slice().sort((a, b) => a.fd - b.fd) : t.succ.concat(t.fs);
      shown.forEach((p) => out.push(p.conn ? "        via Connected, " + longIf(p.ifk) : "        via " + p.ip + " (" + p.fd + "/" + p.rd + "), " + longIf(p.ifk)));
    });
    return out;
  }
  function showEigrpInt(st) {
    if (!st.eigrp) return [];
    const out = ["EIGRP-IPv4 Interfaces for AS(" + st.eigrp.asn + ")",
      "                              Xmit Queue   PeerQ        Mean   Pacing Time   Multicast    Pending",
      "Interface              Peers  Un/Reliable  Un/Reliable  SRTT   Un/Reliable   Flow Timer   Routes"];
    eigrpIfs(st).filter((k) => !eigrpPassive(st, k)).forEach((k) => {
      const n = eigrpNbrs(st).filter((x) => x.k === k && x.up).length;
      out.push(pad(k, 23) + String(n).padStart(5) + "        0/0       0/0" + String(n ? 1 : 0).padStart(12) + "       0/0" + String(n ? 50 : 0).padStart(13) + String(0).padStart(12));
    });
    return out;
  }
  function eigrpProtoLines(st) {
    const e = st.eigrp;
    const out = ['Routing Protocol is "eigrp ' + e.asn + '"', "  Outgoing update filter list for all interfaces is not set", "  Incoming update filter list for all interfaces is not set",
      "  Default networks flagged in outgoing updates", "  Default networks accepted from incoming updates", "  EIGRP-IPv4 Protocol for AS(" + e.asn + ")",
      "    Metric weight K1=1, K2=0, K3=1, K4=0, K5=0", "    Soft SIA disabled", "    NSF-aware route hold timer is 240", "    Router-ID: " + eigrpRid(st),
      "    Topology : 0 (base)", "      Active Timer: 3 min", "      Distance: internal 90 external 170", "      Maximum path: 4", "      Maximum hopcount 100", "      Maximum metric variance 1", "",
      "  Automatic Summarization: " + (e.autoSum ? "enabled" : "disabled"), "  Maximum path: 4", "  Routing for Networks:"];
    e.networks.forEach((n) => { const l = wildLen(n.wild); out.push("    " + (n.classful ? n.addr : l != null ? n.addr + "/" + l : n.addr + " " + n.wild)); });
    const pas = Object.keys(st.ifs).sort(ifSortBrief).filter((k) => !k.startsWith("Lo") && eigrpPassive(st, k));
    if (pas.length) out.push("  Passive Interface(s):", ...pas.map((k) => "    " + longIf(k)));
    out.push("  Routing Information Sources:", "    Gateway         Distance      Last Update");
    eigrpNbrs(st).filter((n) => n.up).forEach((n) => out.push("    " + pad(n.p.ip, 16) + String(90).padStart(8) + "      " + age(st, "eigrp" + n.k + n.p.ip)));
    out.push("  Distance: internal 90 external 170", "");
    return out;
  }
  function eigrpRunLines(st) {
    const e = st.eigrp;
    if (!e) return [];
    const out = ["router eigrp " + e.asn];
    e.networks.forEach((n) => out.push(" network " + eNetText(n)));
    if (e.autoSum) out.push(" auto-summary");
    if (e.passiveDefault) out.push(" passive-interface default", ...e.nonPassive.sort(ifSortBrief).map((k) => " no passive-interface " + longIf(k)));
    else out.push(...e.passive.sort(ifSortBrief).map((k) => " passive-interface " + longIf(k)));
    if (e.cfgRid) out.push(" eigrp router-id " + e.cfgRid);
    out.push("!");
    return out;
  }
  function eigrpLogs(st, log) {
    if (st.eigrp) st.lastEasn = st.eigrp.asn;
    const now = new Map();
    eigrpNbrs(st).forEach((n) => { if (n.up) now.set(n.k + "|" + n.p.ip, n); });
    now.forEach((n, key) => {
      if (st.eigrpUp.has(key)) return;
      log("%DUAL-5-NBRCHANGE: EIGRP-IPv4 " + st.eigrp.asn + ": Neighbor " + n.p.ip + " (" + longIf(n.k) + ") is up: new adjacency");
      st.eigrpUp.add(key);
    });
    [...st.eigrpUp].forEach((key) => {
      if (now.has(key)) return;
      const [k, ip] = key.split("|");
      log("%DUAL-5-NBRCHANGE: EIGRP-IPv4 " + st.lastEasn + ": Neighbor " + ip + " (" + longIf(k) + ") is down: " + (!st.eigrp || !linkUp(st, k) ? "interface down" : eigrpPassive(st, k) ? "interface passive" : "holding time expired"));
      st.eigrpUp.delete(key);
    });
  }

  const EIGRP_DEFS = [
    ["user priv", "show ip eigrp neighbors", (c) => c.out(showEigrpNbr(c.st)), "rt"],
    ["user priv", "show ip eigrp topology", (c) => c.out(showEigrpTopo(c.st)), "rt"],
    ["user priv", "show ip eigrp topology all-links", (c) => c.out(showEigrpTopo(c.st, true)), "rt"],
    ["user priv", "show ip eigrp interfaces", (c) => c.out(showEigrpInt(c.st)), "rt"],
    ["config", "router eigrp <easn>", (c) => {
      if (c.st.eigrp && c.st.eigrp.asn !== c.args[0]) { c.out(["% 演習では EIGRP の AS は1つだけ使える（いまは AS " + c.st.eigrp.asn + "）"]); return; }
      if (!c.st.eigrp) c.st.eigrp = newEigrp(c.args[0]);
      c.st.mode = "reigrp"; c.st.ctx = null;
    }, "rt"],
    ["config", "no router eigrp <easn>", (c) => { if (c.st.eigrp && c.st.eigrp.asn === c.args[0]) c.st.eigrp = null; }, "rt"],
    ["reigrp", "network <ip>", (c) => eNet(c, c.args[0], null), "rt"],
    ["reigrp", "network <ip> <wild>", (c) => eNet(c, c.args[0], c.args[1]), "rt"],
    ["reigrp", "no network <ip>", (c) => eNetDel(c, c.args[0], null), "rt"],
    ["reigrp", "no network <ip> <wild>", (c) => eNetDel(c, c.args[0], c.args[1]), "rt"],
    ["reigrp", "passive-interface <if>", (c) => {
      const e = c.st.eigrp, k = c.args[0];
      if (e.passiveDefault) e.nonPassive = e.nonPassive.filter((x) => x !== k);
      else if (!e.passive.includes(k)) e.passive.push(k);
    }, "rt"],
    ["reigrp", "no passive-interface <if>", (c) => {
      const e = c.st.eigrp, k = c.args[0];
      if (e.passiveDefault) { if (!e.nonPassive.includes(k)) e.nonPassive.push(k); }
      else e.passive = e.passive.filter((x) => x !== k);
    }, "rt"],
    ["reigrp", "passive-interface default", (c) => { const e = c.st.eigrp; e.passiveDefault = true; e.nonPassive = []; e.passive = []; }, "rt"],
    ["reigrp", "no passive-interface default", (c) => { const e = c.st.eigrp; e.passiveDefault = false; e.nonPassive = []; e.passive = []; }, "rt"],
    ["reigrp", "eigrp router-id <ip>", (c) => (c.st.eigrp.cfgRid = c.args[0]), "rt"],
    ["reigrp", "no eigrp router-id", (c) => (c.st.eigrp.cfgRid = null), "rt"],
    ["reigrp", "auto-summary", (c) => (c.st.eigrp.autoSum = true), "rt"],
    ["reigrp", "no auto-summary", (c) => (c.st.eigrp.autoSum = false), "rt"],
    ["if", "bandwidth <bwk>", (c) => ospfOnIfs(c, (i) => (i.bw = c.args[0])), "rt"],
    ["if", "no bandwidth", (c) => ospfOnIfs(c, (i) => (i.bw = null)), "rt"],
    ["if", "delay <dly>", (c) => ospfOnIfs(c, (i) => (i.dly = c.args[0])), "rt"],
    ["if", "no delay", (c) => ospfOnIfs(c, (i) => (i.dly = null)), "rt"],
  ];
  ROUTER_DEFS.push(...EIGRP_DEFS);


  // ---------------------------------------------------------------- ルータ: HSRP のトラッキング
  // track の対象が落ちていれば、その分だけ優先度を下げる
  const trackUp = (st, n) => { const t = st.tracks[n]; return !t || (t.sla != null ? slaUp(st, t.sla) : linkUp(st, t.ifk)); };
  const trackWhat = (t) => (t.sla != null ? "ip sla " + t.sla + " " + (t.kind || "reachability") : "interface " + t.ifk + " line-protocol");
  function hsrpPrio(st, cfg) {
    let p = cfg.prio != null ? cfg.prio : 100;
    Object.keys(cfg.track || {}).forEach((n) => { if (!trackUp(st, +n)) p -= cfg.track[n]; });
    return Math.max(0, p);
  }
  function showTrack(st) {
    const out = [];
    Object.keys(st.tracks).map(Number).sort((a, b) => a - b).forEach((n) => {
      const t = st.tracks[n], up = trackUp(st, n);
      if (t.sla != null) {
        const sla = st.slas[t.sla];
        out.push("Track " + n, "  IP SLA " + t.sla + " " + (t.kind || "reachability"), "  " + (t.kind === "state" ? "State" : "Reachability") + " is " + (up ? "Up" : "Down"),
          "    " + t.changes + " change" + (t.changes === 1 ? "" : "s") + ", last change " + age(st, "track" + n + ":" + t.changes),
          "  Latest operation return code: " + (!sla || !sla.scheduled ? "Unknown" : sla.ok ? "OK" : "Timeout"));
        if (sla && sla.ok) out.push("  Latest RTT (millisecs) 2");
      } else {
        out.push("Track " + n, "  Interface " + longIf(t.ifk) + " line-protocol", "  Line protocol is " + (up ? "Up" : "Down"),
          "    " + t.changes + " change" + (t.changes === 1 ? "" : "s") + ", last change " + age(st, "track" + n + ":" + t.changes));
      }
      const users = [];
      Object.keys(st.ifs).sort(ifSortBrief).forEach((k) => Object.keys(st.ifs[k].standby || {}).forEach((g) => {
        if ((st.ifs[k].standby[g].track || {})[n] != null) users.push("    HSRP " + longIf(k) + " " + g);
      }));
      if (st.statics.some((r) => r.track === n)) users.push("    Static IP Routing 0");
      if (users.length) out.push("  Tracked by:", ...users);
    });
    return out;
  }
  function trackLogs(st, log) {
    Object.keys(st.tracks).forEach((n) => {
      const t = st.tracks[n], up = trackUp(st, +n);
      if (t.last != null && t.last !== up) {
        log("%TRACK-6-STATE: " + n + " " + trackWhat(t) + " " + (up ? "Down -> Up" : "Up -> Down"));
        t.changes++;
      }
      t.last = up;
    });
  }
  const TRACK_DEFS = [
    ["user priv", "show track", (c) => c.out(showTrack(c.st)), "rt"],
    ["config", "track <tobj> interface <if> line-protocol", (c) => {
      const n = c.args[0];
      c.st.tracks[n] = Object.assign(c.st.tracks[n] || { changes: 0, last: null }, { ifk: c.args[1] });
      c.st.mode = "track"; c.st.ctx = n;
    }, "rt"],
    ["config", "no track <tobj>", (c) => delete c.st.tracks[c.args[0]], "rt"],
    ["if", "standby <hgrp> track <tobj> decrement <hprio>", (c) => ospfOnIfs(c, (i) => {
      const s = (i.standby[c.args[0]] = i.standby[c.args[0]] || {});
      s.track = Object.assign(s.track || {}, { [c.args[1]]: c.args[2] });
    }), "rt"],
    ["if", "standby <hgrp> track <tobj>", (c) => ospfOnIfs(c, (i) => {
      const s = (i.standby[c.args[0]] = i.standby[c.args[0]] || {});
      s.track = Object.assign(s.track || {}, { [c.args[1]]: 10 }); // decrement を書かなければ 10
    }), "rt"],
    ["if", "no standby <hgrp> track <tobj>", (c) => ospfOnIfs(c, (i) => { const s = i.standby[c.args[0]]; if (s && s.track) delete s.track[c.args[1]]; }), "rt"],
  ];
  ROUTER_DEFS.push(...TRACK_DEFS);


  // ---------------------------------------------------------------- ルータ: QoS（MQC）と CoPP
  const DSCP_NAMES = { default: 0, ef: 46, af11: 10, af12: 12, af13: 14, af21: 18, af22: 20, af23: 22, af31: 26, af32: 28, af33: 30, af41: 34, af42: 36, af43: 38,
    cs0: 0, cs1: 8, cs2: 16, cs3: 24, cs4: 32, cs5: 40, cs6: 48, cs7: 56 };
  function dscpVal(t) {
    const s = String(t).toLowerCase();
    if (/^\d+$/.test(s)) return +s <= 63 ? +s : null;
    return DSCP_NAMES[s] != null ? DSCP_NAMES[s] : null;
  }
  // 表示に使う名前（ef・af31・cs5 など。名前のない値は数字）
  function dscpName(v) {
    const n = Object.keys(DSCP_NAMES).find((k) => DSCP_NAMES[k] === v && k !== "cs0");
    return n || String(v);
  }
  const fmtBps = (bps) => (bps >= 1000000 && bps % 1000000 === 0 ? bps / 1000000 + " Mbps" : bps >= 1000 && bps % 1000 === 0 ? bps / 1000 + " kbps" : bps + " bps");
  const ifKbps = (st, k) => (st.ifs[k] && st.ifs[k].bw) || 1000000;
  function pmapClasses(P) {
    const cs = P.classes.filter((c) => c.name !== "class-default");
    const d = P.classes.find((c) => c.name === "class-default") || { name: "class-default", implicit: true };
    return cs.concat([d]);
  }
  function cmapHit(st, name, pkt) {
    const cm = st.cmaps[name];
    if (!cm || !cm.matches.length) return false;
    const hit = (m) => (m.kind === "any" ? true : m.kind === "acl" ? !!findAcl(st, m.ref) && aclEval(st, m.ref, pkt).permit : m.vals.includes(pkt.dscp || 0));
    return cm.type === "match-any" ? cm.matches.some(hit) : cm.matches.every(hit);
  }
  // パケットがポリシーのどのクラスに入るか（上のクラスから順に見て、どれにも入らなければ class-default）
  function classify(st, pm, pkt) {
    const P = st.pmaps[pm];
    if (!P) return null;
    return pmapClasses(P).find((cl) => cl.name === "class-default" || cmapHit(st, cl.name, pkt));
  }
  const hasQueueing = (P) => P.classes.some((c) => c.prio || c.bw || c.fq);
  function actionLines(cl, forRun) {
    const out = [];
    if (cl.setDscp != null) out.push("set dscp " + dscpName(cl.setDscp));
    if (cl.prio) out.push(cl.prio.pct ? "priority percent " + cl.prio.pct : cl.prio.kbps ? "priority " + cl.prio.kbps : "priority");
    if (cl.bw) out.push(cl.bw.rem ? "bandwidth remaining percent " + cl.bw.rem : cl.bw.pct ? "bandwidth percent " + cl.bw.pct : "bandwidth " + cl.bw.kbps);
    if (cl.fq) out.push("fair-queue");
    if (cl.police) out.push("police " + cl.police.rate + " conform-action " + cl.police.conform + " exceed-action " + cl.police.exceed);
    if (cl.drop) out.push("drop");
    return forRun ? out : out;
  }
  function qosHeadLines(st) {
    const out = [];
    Object.keys(st.cmaps).forEach((n) => {
      const cm = st.cmaps[n];
      out.push("class-map " + cm.type + " " + n);
      cm.matches.forEach((m) => out.push(" match " + (m.kind === "any" ? "any" : m.kind === "acl" ? "access-group " + (/^\d+$/.test(m.ref) ? m.ref : "name " + m.ref) : "dscp " + m.vals.map(dscpName).join(" "))));
      out.push("!");
    });
    Object.keys(st.pmaps).forEach((n) => {
      out.push("policy-map " + n);
      pmapClasses(st.pmaps[n]).filter((cl) => !cl.implicit).forEach((cl) => { out.push(" class " + cl.name); actionLines(cl, true).forEach((l) => out.push("  " + l)); });
      out.push("!");
    });
    return out;
  }
  const cpLines = (st) => (st.cpPolicy ? ["control-plane", " service-policy input " + st.cpPolicy, "!"] : []);

  function showClassMap(st) {
    const out = [];
    Object.keys(st.cmaps).forEach((n, i) => {
      const cm = st.cmaps[n];
      out.push(" Class Map " + cm.type + " " + n + " (id " + (i + 1) + ")");
      cm.matches.forEach((m) => out.push("   Match " + (m.kind === "any" ? "any " : m.kind === "acl" ? "access-group " + (/^\d+$/.test(m.ref) ? m.ref : "name " + m.ref) : "  dscp " + m.vals.map((v) => dscpName(v) + " (" + v + ")").join(" "))));
      out.push("");
    });
    out.push(" Class Map match-any class-default (id 0)", "   Match any ", "");
    return out;
  }
  function showPolicyMap(st, only) {
    const names = only ? [only] : Object.keys(st.pmaps);
    if (only && !st.pmaps[only]) return ["% policy-map " + only + " not configured"]; // 演習用の表示
    const out = [];
    names.forEach((n) => {
      out.push("  Policy Map " + n);
      pmapClasses(st.pmaps[n]).filter((cl) => !cl.implicit).forEach((cl) => {
        out.push("    Class " + cl.name);
        if (cl.setDscp != null) out.push("      set dscp " + dscpName(cl.setDscp));
        if (cl.prio) out.push(cl.prio.pct ? "      priority " + cl.prio.pct + " (%)" : cl.prio.kbps ? "      priority " + cl.prio.kbps + " (kbps)" : "      priority");
        if (cl.bw) out.push(cl.bw.rem ? "      bandwidth remaining " + cl.bw.rem + " (%)" : cl.bw.pct ? "      bandwidth " + cl.bw.pct + " (%)" : "      bandwidth " + cl.bw.kbps + " (kbps)");
        if (cl.fq) out.push("      fair-queue");
        if (cl.police) out.push("      police cir " + cl.police.rate + " bc " + Math.max(1500, Math.floor(cl.police.rate / 32)), "        conform-action " + cl.police.conform, "        exceed-action " + cl.police.exceed);
        if (cl.drop) out.push("      drop");
      });
      out.push("");
    });
    return out;
  }
  // CoPP のカウンタ: 演習の「通信」（lab.flows）を、クラスに当てはめて数える
  function cpCounters(st) {
    const cnt = {};
    if (!st.cpPolicy || !st.pmaps[st.cpPolicy]) return cnt;
    (st.flows || []).filter((f) => f.cp).forEach((f) => {
      const cl = classify(st, st.cpPolicy, flowPkt(f));
      const pk = f.bps ? 2500 : 20, by = pk * (f.bps ? 100 : 60);
      const x = (cnt[cl.name] = cnt[cl.name] || { pk: 0, by: 0, cpk: 0, cby: 0, epk: 0, eby: 0, rate: 0, drop: 0 });
      x.pk += pk; x.by += by; x.rate += f.bps || 1000;
      if (cl.drop) { x.drop += f.bps || 1000; return; }
      if (cl.police) {
        const ratio = f.bps && f.bps > cl.police.rate ? cl.police.rate / f.bps : 1;
        const c = Math.round(pk * ratio);
        x.cpk += c; x.cby += c * (by / pk); x.epk += pk - c; x.eby += (pk - c) * (by / pk);
        if (cl.police.exceed === "drop") x.drop += Math.max(0, (f.bps || 0) - cl.police.rate);
      }
    });
    return cnt;
  }
  function policyStatLines(st, pm, counters, kbps) {
    const out = [];
    const P = st.pmaps[pm];
    if (P.classes.some((c) => c.prio)) out.push("    queue stats for all priority classes:", "      Queueing", "      queue limit 512 packets", "      (queue depth/total drops/no-buffer drops) 0/0/0", "      (pkts output/bytes output) 0/0", "");
    pmapClasses(P).forEach((cl) => {
      const cm = st.cmaps[cl.name];
      const x = counters[cl.name] || { pk: 0, by: 0, cpk: 0, cby: 0, epk: 0, eby: 0, rate: 0, drop: 0 };
      out.push("    Class-map: " + cl.name + " (" + (cl.name === "class-default" ? "match-any" : cm ? cm.type : "match-all") + ")",
        "      " + x.pk + " packets, " + x.by + " bytes", "      5 minute offered rate " + x.rate + " bps, drop rate " + x.drop + " bps");
      if (cl.name === "class-default") out.push("      Match: any ");
      else if (!cm) out.push("      Match: (class-map がない)");
      else cm.matches.forEach((m) => out.push("      Match: " + (m.kind === "any" ? "any " : m.kind === "acl" ? "access-group " + (/^\d+$/.test(m.ref) ? m.ref : "name " + m.ref) : " dscp " + m.vals.map((v) => dscpName(v) + " (" + v + ")").join(" "))));
      if (cl.prio) {
        const k = cl.prio.pct ? Math.floor((kbps * cl.prio.pct) / 100) : cl.prio.kbps || kbps;
        out.push("      Priority: " + (cl.prio.pct ? cl.prio.pct + "% (" + k + " kbps)" : k + " kbps") + ", burst bytes " + Math.floor(k * 25) + ", b/w exceed drops: 0");
      }
      if (cl.bw || cl.fq) {
        out.push("      Queueing", "      queue limit 64 packets", "      (queue depth/total drops/no-buffer drops" + (cl.fq ? "/flowdrops) 0/0/0/0" : ") 0/0/0"), "      (pkts output/bytes output) 0/0");
        if (cl.bw) out.push(cl.bw.rem ? "      bandwidth remaining " + cl.bw.rem + "%" : cl.bw.pct ? "      bandwidth " + cl.bw.pct + "% (" + Math.floor((kbps * cl.bw.pct) / 100) + " kbps)" : "      bandwidth " + cl.bw.kbps + " kbps");
        if (cl.fq) out.push("      Fair-queue: per-flow queue limit 16 packets");
      }
      if (cl.setDscp != null) out.push("      QoS Set", "        dscp " + dscpName(cl.setDscp), "          Packets marked 0");
      if (cl.police) {
        out.push("      police:", "          cir " + cl.police.rate + " bps, bc " + Math.max(1500, Math.floor(cl.police.rate / 32)) + " bytes",
          "        conformed " + x.cpk + " packets, " + x.cby + " bytes; actions:", "          " + cl.police.conform,
          "        exceeded " + x.epk + " packets, " + x.eby + " bytes; actions:", "          " + cl.police.exceed,
          "        conformed " + Math.min(x.rate, cl.police.rate) + " bps, exceeded " + Math.max(0, x.rate - cl.police.rate) + " bps");
      }
      if (cl.drop) out.push("      drop");
      out.push("");
    });
    return out;
  }
  function showPmapCp(st) {
    if (!st.cpPolicy) return [];
    if (!st.pmaps[st.cpPolicy]) return [" Control Plane ", "", "  Service-policy input: " + st.cpPolicy + " (policy-map がない)"];
    return [" Control Plane ", "", "  Service-policy input: " + st.cpPolicy, ""].concat(policyStatLines(st, st.cpPolicy, cpCounters(st), 1000000));
  }
  function showPmapIf(st, only) {
    const out = [];
    Object.keys(st.ifs).sort(ifSortBrief).filter((k) => !only || k === only).forEach((k) => {
      const c = st.ifs[k];
      if (!c.spIn && !c.spOut) return;
      out.push(" " + longIf(k), "");
      [["input", c.spIn], ["output", c.spOut]].forEach(([dir, pm]) => {
        if (!pm || !st.pmaps[pm]) return;
        out.push("  Service-policy " + dir + ": " + pm, "", ...policyStatLines(st, pm, {}, ifKbps(st, k)));
      });
    });
    return out;
  }
  // 付けてよいポリシーか（付ける場所ごとの決まり。メッセージは演習用に日本語）
  function attachErr(st, pm, where, k) {
    const P = st.pmaps[pm];
    if (!P) return "policy map " + pm + " not configured";
    if (where === "cp" && hasQueueing(P)) return "% control-plane のポリシーには priority・bandwidth・fair-queue（キューの設定）は使えない（演習用の表示）";
    if (where === "input" && hasQueueing(P)) return "% priority・bandwidth・fair-queue は output でしか使えない。入ってくる向き（input）ではキューを作れない（演習用の表示）";
    if (where === "output") {
      const kbps = ifKbps(st, k);
      const sum = P.classes.reduce((a, cl) => a + (cl.prio ? (cl.prio.pct ? (kbps * cl.prio.pct) / 100 : cl.prio.kbps || 0) : 0) + (cl.bw && !cl.bw.rem ? (cl.bw.pct ? (kbps * cl.bw.pct) / 100 : cl.bw.kbps) : 0), 0);
      if (sum > kbps) return "% " + longIf(k) + " の帯域（" + kbps + " kbps）より、priority と bandwidth の合計（" + Math.round(sum) + " kbps）が大きい（演習用の表示）";
    }
    return null;
  }
  function pmapAction(c, fn) {
    const P = c.st.pmaps[c.st.ctx.pm];
    const cl = P.classes.find((x) => x.name === c.st.ctx.cls);
    const err = fn(cl);
    if (err) c.out([err]);
  }
  const notInDefault = (cl, what) => (cl.name === "class-default" && what === "priority" ? "% priority は class-default には書けない（演習用の表示）" : null);
  const flowPkt = (f) => ({ src: f.src, dst: f.dst, proto: f.proto, dport: f.dport, dscp: f.dscp || 0 });
  // CoPP: ルータ宛ての通信が、control-plane のポリシーでどう扱われるか
  function coppEval(st, f) {
    if (!st.cpPolicy || !st.pmaps[st.cpPolicy]) return { ok: true, note: "CoPP がないので、そのまま CPU に届く", cls: null };
    const cl = classify(st, st.cpPolicy, flowPkt(f));
    const tag = "クラス " + cl.name;
    if (cl.drop || (cl.police && cl.police.conform === "drop")) return { ok: false, why: tag + " で捨てられた", cls: cl };
    if (cl.police) {
      if (f.bps && f.bps > cl.police.rate) return { ok: true, note: tag + " の police で " + fmtBps(cl.police.rate) + " までに絞られ、超えた分は" + (cl.police.exceed === "drop" ? "捨てられる" : "そのまま通る"), cls: cl, limited: cl.police.exceed === "drop" };
      return { ok: true, note: tag + "（police の範囲内）", cls: cl };
    }
    return { ok: true, note: tag + (f.bps ? "。量を絞っていないので、そのまま CPU に届く" : ""), cls: cl };
  }
  const coppOf = (st, name) => { const f = (st.flows || []).find((x) => x.name === name); return f ? coppEval(st, f) : { ok: false }; };

  const QOS_DEFS = [
    ["user priv", "show class-map", (c) => c.out(showClassMap(c.st)), "rt"],
    ["user priv", "show policy-map", (c) => c.out(showPolicyMap(c.st)), "rt"],
    ["user priv", "show policy-map control-plane", (c) => c.out(showPmapCp(c.st)), "rt"],
    ["user priv", "show policy-map interface", (c) => c.out(showPmapIf(c.st)), "rt"],
    ["user priv", "show policy-map interface <if>", (c) => c.out(showPmapIf(c.st, c.args[0])), "rt"],
    ["user priv", "show policy-map <word>", (c) => c.out(showPolicyMap(c.st, c.args[0])), "rt"],

    ["config", "class-map <word>", (c) => qosCmap(c, null), "rt"],
    ["config", "class-map (match-all|match-any) <word>", (c) => qosCmap(c, c.cmd.ctx.split(" ")[1]), "rt"],
    ["config", "no class-map <word>", (c) => {
      const used = Object.keys(c.st.pmaps).find((p) => c.st.pmaps[p].classes.some((cl) => cl.name === c.args[0]));
      if (used) { c.out(["Class-map " + c.args[0] + " is being used"]); return; }
      delete c.st.cmaps[c.args[0]];
    }, "rt"],
    ["cmap", "match access-group name <word>", (c) => cmAdd(c, { kind: "acl", ref: c.args[0] }), "rt"],
    ["cmap", "match access-group <num>", (c) => cmAdd(c, { kind: "acl", ref: String(c.args[0]) }), "rt"],
    ["cmap", "match (dscp|ip dscp) <dscpl>", (c) => cmAdd(c, { kind: "dscp", vals: c.args[0] }), "rt"],
    ["cmap", "match any", (c) => cmAdd(c, { kind: "any" }), "rt"],
    ["cmap", "no match access-group name <word>", (c) => cmDel(c, (m) => m.kind === "acl" && m.ref === c.args[0]), "rt"],
    ["cmap", "no match access-group <num>", (c) => cmDel(c, (m) => m.kind === "acl" && m.ref === String(c.args[0])), "rt"],
    ["cmap", "no match (dscp|ip dscp) <dscpl>", (c) => cmDel(c, (m) => m.kind === "dscp" && m.vals.join() === c.args[0].join()), "rt"],
    ["cmap", "no match any", (c) => cmDel(c, (m) => m.kind === "any"), "rt"],
    ["cmap pmap", "description <line>", () => {}, "rt"],

    ["config", "policy-map <word>", (c) => {
      if (!c.st.pmaps[c.args[0]]) c.st.pmaps[c.args[0]] = { classes: [] };
      c.st.mode = "pmap"; c.st.ctx = c.args[0];
    }, "rt"],
    ["config", "no policy-map <word>", (c) => {
      const n = c.args[0];
      if (c.st.cpPolicy === n || Object.values(c.st.ifs).some((i) => i.spIn === n || i.spOut === n)) { c.out(["Policy map " + n + " is in use"]); return; }
      delete c.st.pmaps[n];
    }, "rt"],
    ["pmap", "class <word>", (c) => {
      const n = c.args[0], P = c.st.pmaps[c.st.ctx];
      if (n !== "class-default" && !c.st.cmaps[n]) { c.out(["% class-map " + n + " not configured"]); return; }
      if (!P.classes.some((x) => x.name === n)) P.classes.push({ name: n });
      c.st.mode = "pmapc"; c.st.ctx = { pm: c.st.ctx, cls: n };
    }, "rt"],
    ["pmap", "no class <word>", (c) => { const P = c.st.pmaps[c.st.ctx]; P.classes = P.classes.filter((x) => x.name !== c.args[0]); }, "rt"],
    ["pmapc", "police <bps> conform-action (transmit|drop) exceed-action (transmit|drop)", (c) => polSet(c, 0), "rt"],
    ["pmapc", "police cir <bps> conform-action (transmit|drop) exceed-action (transmit|drop)", (c) => polSet(c, 1), "rt"],
    ["pmapc", "police <bps>", (c) => pmapAction(c, (cl) => { cl.police = { rate: c.args[0], conform: "transmit", exceed: "drop" }; }), "rt"],
    ["pmapc", "police cir <bps>", (c) => pmapAction(c, (cl) => { cl.police = { rate: c.args[0], conform: "transmit", exceed: "drop" }; }), "rt"],
    ["pmapc", "no police", (c) => pmapAction(c, (cl) => { cl.police = null; }), "rt"],
    ["pmapc", "drop", (c) => pmapAction(c, (cl) => { cl.drop = true; }), "rt"],
    ["pmapc", "no drop", (c) => pmapAction(c, (cl) => { cl.drop = false; }), "rt"],
    ["pmapc", "set (dscp|ip dscp) <dscp>", (c) => pmapAction(c, (cl) => { cl.setDscp = c.args[0]; }), "rt"],
    ["pmapc", "no set (dscp|ip dscp) <dscp>", (c) => pmapAction(c, (cl) => { cl.setDscp = null; }), "rt"],
    ["pmapc", "priority", (c) => pmapAction(c, (cl) => qPrio(cl, {})), "rt"],
    ["pmapc", "priority <kbps>", (c) => pmapAction(c, (cl) => qPrio(cl, { kbps: c.args[0] })), "rt"],
    ["pmapc", "priority percent <pct>", (c) => pmapAction(c, (cl) => qPrio(cl, { pct: c.args[0] })), "rt"],
    ["pmapc", "no priority", (c) => pmapAction(c, (cl) => { cl.prio = null; }), "rt"],
    ["pmapc", "bandwidth <kbps>", (c) => pmapAction(c, (cl) => qBw(cl, { kbps: c.args[0] })), "rt"],
    ["pmapc", "bandwidth percent <pct>", (c) => pmapAction(c, (cl) => qBw(cl, { pct: c.args[0] })), "rt"],
    ["pmapc", "bandwidth remaining percent <pct>", (c) => pmapAction(c, (cl) => qBw(cl, { rem: c.args[0] })), "rt"],
    ["pmapc", "no bandwidth", (c) => pmapAction(c, (cl) => { cl.bw = null; }), "rt"],
    ["pmapc", "fair-queue", (c) => pmapAction(c, (cl) => { cl.fq = true; }), "rt"],
    ["pmapc", "no fair-queue", (c) => pmapAction(c, (cl) => { cl.fq = false; }), "rt"],
    ["pmapc", "exit", (c) => { c.st.mode = "pmap"; c.st.ctx = c.st.ctx.pm; }, "rt"],

    ["config", "control-plane", (c) => { c.st.mode = "cp"; c.st.ctx = null; }, "rt"],
    ["cp", "service-policy input <word>", (c) => {
      const err = attachErr(c.st, c.args[0], "cp");
      if (err) { c.out([err]); return; }
      c.st.cpPolicy = c.args[0];
    }, "rt"],
    ["cp", "no service-policy input <word>", (c) => { if (c.st.cpPolicy === c.args[0]) c.st.cpPolicy = null; }, "rt"],
    ["if", "service-policy (input|output) <word>", (c) => {
      const dir = c.cmd.ctx.split(" ")[1];
      for (const k of c.st.ctx) {
        const err = attachErr(c.st, c.args[0], dir, k);
        if (err) { c.out([err]); return; }
      }
      ospfOnIfs(c, (i) => { if (dir === "input") i.spIn = c.args[0]; else i.spOut = c.args[0]; });
    }, "rt"],
    ["if", "no service-policy (input|output) <word>", (c) => {
      const dir = c.cmd.ctx.split(" ")[2];
      ospfOnIfs(c, (i) => { if (dir === "input" && i.spIn === c.args[0]) i.spIn = null; if (dir === "output" && i.spOut === c.args[0]) i.spOut = null; });
    }, "rt"],
  ];
  function qosCmap(c, type) {
    const n = c.args[0];
    if (n === "class-default") { c.out(["% class-default は最初からある（作り直せない）"]); return; }
    if (!c.st.cmaps[n]) c.st.cmaps[n] = { type: type || "match-all", matches: [] };
    else if (type) c.st.cmaps[n].type = type;
    c.st.mode = "cmap"; c.st.ctx = n;
  }
  function cmAdd(c, m) {
    const cm = c.st.cmaps[c.st.ctx];
    if (!cm.matches.some((x) => JSON.stringify(x) === JSON.stringify(m))) cm.matches.push(m);
  }
  function cmDel(c, pred) {
    const cm = c.st.cmaps[c.st.ctx];
    cm.matches = cm.matches.filter((m) => !pred(m));
  }
  function polSet(c, off) {
    const w = c.cmd.ctx.split(" ");
    pmapAction(c, (cl) => { cl.police = { rate: c.args[0], conform: w[3 + off], exceed: w[5 + off] }; });
  }
  function qPrio(cl, v) {
    const e = notInDefault(cl, "priority");
    if (e) return e;
    if (cl.bw) return "% priority と bandwidth は同じクラスに書けない。先に no bandwidth で消す（演習用の表示）";
    cl.prio = v;
    return null;
  }
  function qBw(cl, v) {
    if (cl.prio) return "% priority と bandwidth は同じクラスに書けない。先に no priority で消す（演習用の表示）";
    cl.bw = v;
    return null;
  }
  ROUTER_DEFS.push(...QOS_DEFS);

  // ---------------------------------------------------------------- ルータ: IP SLA（icmp-echo）
  // 結果は、コマンドを打つたびに1回だけ測る（いまのルーティングテーブルで宛先に届くか）。track はこの結果を見る
  function slaProbe(st, ip) {
    const r = lookup(st, ip);
    if (!r) return false;
    if (!r.via) { const L = st.links[r.ifk]; return !!L && (L.ip === ip || (L.hosts || []).includes(ip)); }
    const nh = r.via[0].ip;
    const k = Object.keys(st.links).find((x) => st.ifs[x] && st.ifs[x].ip && linkUp(st, x) && inNet(nh, netOf(st.ifs[x].ip.addr, ifLen(st.ifs[x])), ifLen(st.ifs[x])));
    if (!k) return false;
    const L = st.links[k];
    if (L.internet) return true;
    const peer = L.peer && st.world && st.world.devs[L.peer];
    if (!peer) return false;
    // 隣のルータ（ISP）から先: 上流（インターネット）につながるポートが動いていれば届く
    return Object.keys(peer.links).some((x) => linkUp(peer, x) && (peer.links[x].internet || (peer.links[x].hosts || []).includes(ip)));
  }
  const slaUp = (st, n) => { const s = st.slas[n]; return !!s && s.scheduled && s.ok === true; };
  function slaRun(st) {
    Object.keys(st.slas).forEach((n) => {
      const s = st.slas[n];
      if (!s.scheduled || !s.target) return;
      s.ok = slaProbe(st, s.target);
      if (s.ok) s.succ++; else s.fail++;
    });
  }
  function showSlaSummary(st) {
    const out = ["IPSLAs Latest Operation Summary", "Codes: * active, ^ inactive, ~ pending", "All Stats are in milliseconds. Stats with u are in microseconds", "",
      "ID           Type        Destination       Stats       Return      Last", "                                                        Code        Run",
      "-----------------------------------------------------------------------"];
    Object.keys(st.slas).map(Number).sort((a, b) => a - b).forEach((n) => {
      const s = st.slas[n];
      const code = !s.scheduled ? "-" : s.ok ? "OK" : "Timeout";
      out.push(pad((s.scheduled ? "*" : "^") + n, 13) + pad("icmp-echo", 12) + pad(s.target || "-", 18) + pad(s.scheduled && s.ok ? "RTT=2" : "-", 12) + pad(code, 12) + (s.scheduled ? "3 seconds ago" : "Never"));
    });
    return out;
  }
  function showSlaStats(st) {
    const out = ["IPSLAs Latest Operation Statistics", ""];
    Object.keys(st.slas).map(Number).sort((a, b) => a - b).forEach((n) => {
      const s = st.slas[n];
      out.push("IPSLA operation id: " + n);
      if (!s.scheduled) { out.push("        Number of successes: Unknown", "        Number of failures: Unknown", "Operation time to live: 0", ""); return; }
      out.push("        Latest RTT: " + (s.ok ? "2 milliseconds" : "NoConnection/Busy/Timeout"), "Latest operation start time: *12:00:03.000 JST Mon Dec 1 2026",
        "Latest operation return code: " + (s.ok ? "OK" : "Timeout"), "Number of successes: " + s.succ, "Number of failures: " + s.fail, "Operation time to live: Forever", "");
    });
    return out;
  }
  function slaRunLines(st) {
    const out = [];
    Object.keys(st.slas).map(Number).sort((a, b) => a - b).forEach((n) => {
      const s = st.slas[n];
      out.push("ip sla " + n);
      if (s.target) out.push(" icmp-echo " + s.target + (s.src ? " source-interface " + longIf(s.src) : ""));
      if (s.freq !== 60) out.push(" frequency " + s.freq);
      if (s.scheduled) out.push("ip sla schedule " + n + " life forever start-time now");
    });
    if (out.length) out.push("!");
    return out;
  }
  const ASSURE_RT_DEFS = [
    ["user priv", "show ip sla summary", (c) => c.out(showSlaSummary(c.st)), "rt"],
    ["user priv", "show ip sla statistics", (c) => c.out(showSlaStats(c.st)), "rt"],
    ["config", "ip sla <slaid>", (c) => {
      const n = c.args[0];
      if (c.st.slas[n] && c.st.slas[n].scheduled) { c.out(["%Entry already running and cannot be modified", "(only can delete (no) and start over)", "(check to see if the probe has finished exiting)"]); return; }
      c.st.slas[n] = c.st.slas[n] || { target: null, src: null, freq: 60, scheduled: false, ok: null, succ: 0, fail: 0 };
      c.st.mode = "sla"; c.st.ctx = n;
    }, "rt"],
    ["config", "no ip sla <slaid>", (c) => delete c.st.slas[c.args[0]], "rt"],
    ["sla", "icmp-echo <ip>", (c) => { Object.assign(c.st.slas[c.st.ctx], { target: c.args[0], src: null }); c.st.mode = "slaecho"; }, "rt"],
    ["sla", "icmp-echo <ip> source-interface <if>", (c) => { Object.assign(c.st.slas[c.st.ctx], { target: c.args[0], src: c.args[1] }); c.st.mode = "slaecho"; }, "rt"],
    ["slaecho", "frequency <secs>", (c) => (c.st.slas[c.st.ctx].freq = c.args[0]), "rt"],
    ["slaecho", "timeout <num>", () => {}, "rt"],
    ["slaecho", "threshold <num>", () => {}, "rt"],
    ["config", "ip sla schedule <slaid> life forever start-time now", (c) => {
      const s = c.st.slas[c.args[0]];
      if (!s) { c.out(["%Cannot schedule: entry " + c.args[0] + " does not exist"]); return; }
      if (!s.target) { c.out(["%Cannot schedule: probe type is not configured"]); return; } // 演習用の表示
      s.scheduled = true;
    }, "rt"],
    ["config", "no ip sla schedule <slaid>", (c) => { const s = c.st.slas[c.args[0]]; if (s) { s.scheduled = false; s.ok = null; } }, "rt"],
    ["config", "track <tobj> ip sla <slaid> (reachability|state)", (c) => {
      const n = c.args[0];
      c.st.tracks[n] = Object.assign(c.st.tracks[n] || { changes: 0, last: null }, { ifk: null, sla: c.args[1], kind: c.cmd.ctx.split(" ").pop() });
      c.st.mode = "track"; c.st.ctx = n;
    }, "rt"],
    ["track", "delay (up|down) <secs>", () => {}, "rt"],
    ["track", "delay down <secs> up <secs>", () => {}, "rt"],
    ["config", "ip route <ip> <mask> <ip> <ad>", (c) => addStatic(c, { nh: c.args[2], ad: c.args[3] }), "rt"],
    ["config", "ip route <ip> <mask> <ip> track <tobj>", (c) => addStatic(c, { nh: c.args[2], track: c.args[3] }), "rt"],
    ["config", "ip route <ip> <mask> <ip> <ad> track <tobj>", (c) => addStatic(c, { nh: c.args[2], ad: c.args[3], track: c.args[4] }), "rt"],
  ];
  ROUTER_DEFS.push(...ASSURE_RT_DEFS);


  // ---------------------------------------------------------------- ルータ: syslog・SNMP
  const SEV = ["emergencies", "alerts", "critical", "errors", "warnings", "notifications", "informational", "debugging"];
  const sevOf = (st) => (st.logTrap != null ? st.logTrap : 6);
  function showLogging(st) {
    const out = ["Syslog logging: enabled (0 messages dropped, 0 messages rate-limited, 0 flushes, 0 overruns, xml disabled, filtering disabled)", "",
      "No Active Message Discriminator.", "", "", "No Inactive Message Discriminator.", "", "",
      "    Console logging: level debugging, 42 messages logged, xml disabled,", "                     filtering disabled",
      "    Monitor logging: level debugging, 0 messages logged, xml disabled,", "                     filtering disabled",
      "    Buffer logging:  level " + (st.logBuf != null ? SEV[st.logBuf] : "debugging") + ", 42 messages logged, xml disabled,", "                    filtering disabled",
      "    Exception Logging: size (4096 bytes)", "    Count and timestamp logging messages: disabled", "    Persistent logging: disabled", "",
      "No active filter modules.", "", "    Trap logging: level " + SEV[sevOf(st)] + ", 45 message lines logged"];
    st.logHosts.forEach((ip) => out.push("        Logging to " + ip + "  (udp port 514, audit disabled,", "              link up),", "              12 message lines logged,", "              0 message lines rate-limited,", "              0 message lines dropped-by-MD,", "              xml disabled, sequence number disabled", "              filtering disabled"));
    if (st.logSrc) out.push("        Logging Source-Interface:       VRF Name:", "        " + pad(longIf(st.logSrc), 32));
    out.push("", "Log Buffer (8192 bytes):", "");
    const ts = st.tsLog === "msec" ? "*Dec  1 12:00:03.215: " : st.tsLog === "dt" ? "*Dec  1 12:00:03: " : "*00:41:12: ";
    out.push(ts + "%SYS-5-CONFIG_I: Configured from console by console");
    return out;
  }
  function showSnmpUser(st) {
    const out = [];
    Object.keys(st.snmpUsers).forEach((u) => {
      const x = st.snmpUsers[u];
      out.push("", "User name: " + u, "Engine ID: 800000090300AABBCC000100", "storage-type: nonvolatile        active",
        "Authentication Protocol: " + (x.auth ? x.auth.toUpperCase() : "None"), "Privacy Protocol: " + (x.priv ? x.priv.toUpperCase() : "None"), "Group-name: " + x.group);
    });
    return out;
  }
  function showSnmpGroup(st) {
    const out = [];
    Object.keys(st.snmpGroups).forEach((g) => {
      const x = st.snmpGroups[g];
      out.push("groupname: " + g + "                             security model:v3 " + x.sec, "contextname: <no context specified>                storage-type: nonvolatile",
        "readview : v1default                               writeview: <no writeview specified>", "notifyview: <no notifyview specified>", "row status: active", "");
    });
    Object.keys(st.snmpComms).forEach((n) => {
      out.push("groupname: " + n + "                             security model:v1", "contextname: <no context specified>                storage-type: permanent",
        "readview : v1default                               writeview: " + (st.snmpComms[n].rw ? "v1default" : "<no writeview specified>"), "notifyview: <no notifyview specified>", "row status: active", "",
        "groupname: " + n + "                             security model:v2c", "contextname: <no context specified>                storage-type: permanent",
        "readview : v1default                               writeview: " + (st.snmpComms[n].rw ? "v1default" : "<no writeview specified>"), "notifyview: <no notifyview specified>", "row status: active", "");
    });
    return out;
  }
  function mgmtLines(st) {
    const out = [];
    if (st.tsLog) out.push("service timestamps log " + (st.tsLog === "up" ? "uptime" : "datetime" + (st.tsLog === "msec" ? " msec" : "")));
    if (st.logBuf != null) out.push("logging buffered " + SEV[st.logBuf]);
    if (st.logTrap != null) out.push("logging trap " + SEV[st.logTrap]);
    if (st.logSrc) out.push("logging source-interface " + longIf(st.logSrc));
    st.logHosts.forEach((ip) => out.push("logging host " + ip));
    Object.keys(st.snmpComms).forEach((n) => out.push("snmp-server community " + n + " " + (st.snmpComms[n].rw ? "RW" : "RO") + (st.snmpComms[n].acl ? " " + st.snmpComms[n].acl : "")));
    Object.keys(st.snmpGroups).forEach((g) => out.push("snmp-server group " + g + " v3 " + st.snmpGroups[g].sec));
    if (st.snmpLoc) out.push("snmp-server location " + st.snmpLoc);
    if (st.snmpContact) out.push("snmp-server contact " + st.snmpContact);
    if (st.snmpTraps) out.push("snmp-server enable traps");
    st.snmpHosts.forEach((h) => out.push("snmp-server host " + h.ip + " version " + (h.ver === "3" ? "3 " + h.sec : h.ver) + " " + h.name));
    if (out.length) out.push("!");
    return out;
  }
  const sevArg = (t) => { const s = String(t).toLowerCase(); if (/^[0-7]$/.test(s)) return +s; const i = SEV.findIndex((x) => x.startsWith(s) && s.length >= 2); return i >= 0 ? i : null; };
  const MGMT_DEFS = [
    ["user priv", "show logging", (c) => c.out(showLogging(c.st)), "rt"],
    ["user priv", "show snmp user", (c) => c.out(showSnmpUser(c.st)), "rt"],
    ["user priv", "show snmp group", (c) => c.out(showSnmpGroup(c.st)), "rt"],
    ["user priv", "show snmp community", (c) => c.out(Object.keys(c.st.snmpComms).flatMap((n) => ["", "Community name: " + n, "Community Index: " + n, "Community SecurityName: " + n, "storage-type: nonvolatile        active"])), "rt"],
    ["config", "logging host <ip>", (c) => { if (!c.st.logHosts.includes(c.args[0])) c.st.logHosts.push(c.args[0]); }, "rt"],
    ["config", "logging <ip>", (c) => { if (!c.st.logHosts.includes(c.args[0])) c.st.logHosts.push(c.args[0]); }, "rt"],
    ["config", "no logging host <ip>", (c) => (c.st.logHosts = c.st.logHosts.filter((x) => x !== c.args[0])), "rt"],
    ["config", "logging trap <sev>", (c) => (c.st.logTrap = c.args[0] === 6 ? null : c.args[0]), "rt"],
    ["config", "no logging trap", (c) => (c.st.logTrap = null), "rt"],
    ["config", "logging buffered <sev>", (c) => (c.st.logBuf = c.args[0]), "rt"],
    ["config", "no logging buffered", (c) => (c.st.logBuf = null), "rt"],
    ["config", "logging source-interface <if>", (c) => (c.st.logSrc = c.args[0]), "rt"],
    ["config", "service timestamps log datetime msec", (c) => (c.st.tsLog = "msec"), "rt"],
    ["config", "service timestamps log datetime", (c) => (c.st.tsLog = "dt"), "rt"],
    ["config", "service timestamps log uptime", (c) => (c.st.tsLog = "up"), "rt"],
    ["config", "snmp-server community <word> (ro|rw)", (c) => (c.st.snmpComms[c.args[0]] = { rw: c.cmd.ctx.endsWith("rw"), acl: null }), "rt"],
    ["config", "snmp-server community <word> (ro|rw) <aclref>", (c) => (c.st.snmpComms[c.args[0]] = { rw: / rw /.test(c.cmd.ctx + " "), acl: c.args[1] }), "rt"],
    ["config", "no snmp-server community <word>", (c) => delete c.st.snmpComms[c.args[0]], "rt"],
    ["config", "snmp-server group <word> v3 (noauth|auth|priv)", (c) => (c.st.snmpGroups[c.args[0]] = { sec: c.cmd.ctx.split(" ").pop() }), "rt"],
    ["config", "no snmp-server group <word> v3 (noauth|auth|priv)", (c) => delete c.st.snmpGroups[c.args[0]], "rt"],
    ["config", "snmp-server user <word> <word> v3", (c) => snmpUser(c, null, null), "rt"],
    ["config", "snmp-server user <word> <word> v3 auth (sha|md5) <word>", (c) => snmpUser(c, c.cmd.ctx.split(" ")[6], null), "rt"],
    ["config", "snmp-server user <word> <word> v3 auth (sha|md5) <word> priv (aes 128|aes 256|des|3des) <word>", (c) => {
      const w = c.cmd.ctx.split(" ");
      snmpUser(c, w[6], w[9] === "aes" ? "aes" + w[10] : w[9]);
    }, "rt"],
    ["config", "no snmp-server user <word> <word> v3", (c) => delete c.st.snmpUsers[c.args[0]], "rt"],
    ["config", "snmp-server host <ip> version 3 (noauth|auth|priv) <word>", (c) => snmpHost(c, "3", c.cmd.ctx.split(" ")[5], c.args[1]), "rt"],
    ["config", "snmp-server host <ip> version (1|2c) <word>", (c) => snmpHost(c, c.cmd.ctx.split(" ")[4], null, c.args[1]), "rt"],
    ["config", "no snmp-server host <ip>", (c) => (c.st.snmpHosts = c.st.snmpHosts.filter((h) => h.ip !== c.args[0])), "rt"],
    ["config", "snmp-server enable traps", (c) => (c.st.snmpTraps = true), "rt"],
    ["config", "snmp-server location <line>", (c) => (c.st.snmpLoc = c.args[0]), "rt"],
    ["config", "snmp-server contact <line>", (c) => (c.st.snmpContact = c.args[0]), "rt"],
  ];
  function snmpUser(c, auth, priv) {
    const [u, g] = c.args;
    if (!c.st.snmpGroups[g]) c.out(["% グループ " + g + " がまだない。ユーザは作ったが、グループを作るまで使えない（演習用の表示）"]);
    c.st.snmpUsers[u] = { group: g, auth, priv };
    // パスワードは show running-config に出ない（IOS と同じ）
  }
  function snmpHost(c, ver, sec, name) {
    c.st.snmpHosts = c.st.snmpHosts.filter((h) => h.ip !== c.args[0]);
    c.st.snmpHosts.push({ ip: c.args[0], ver, sec, name });
  }
  ROUTER_DEFS.push(...MGMT_DEFS);


  // ---------------------------------------------------------------- スイッチ: SPAN（ローカル）
  function monSession(st, n) { return (st.mon[n] = st.mon[n] || { src: [], dst: null }); }
  function monSrc(c, src) {
    const n = c.args[0], m = monSession(c.st, n);
    if (src.ifk && m.dst === src.ifk) { c.out(["% Interface " + src.ifk + " is already a destination port for session " + n]); return; }
    if (src.ifk && m.src.some((x) => x.vlan)) { c.out(["% 1つのセッションで、送信元のポートと VLAN は混ぜられない（演習用の表示）"]); return; }
    if (src.vlan && m.src.some((x) => x.ifk)) { c.out(["% 1つのセッションで、送信元のポートと VLAN は混ぜられない（演習用の表示）"]); return; }
    m.src = m.src.filter((x) => (src.ifk ? x.ifk !== src.ifk : x.vlan !== src.vlan));
    m.src.push(src);
  }
  const dirName = { rx: "RX Only", tx: "TX Only", both: "Both" };
  function showMonitor(st, only) {
    const out = [];
    Object.keys(st.mon).map(Number).sort((a, b) => a - b).filter((n) => !only || n === only).forEach((n) => {
      const m = st.mon[n];
      out.push("Session " + n, "---------", "Type                     : Local Session");
      const ports = m.src.filter((x) => x.ifk), vl = m.src.filter((x) => x.vlan);
      if (ports.length) {
        out.push("Source Ports             :");
        ["rx", "tx", "both"].forEach((d) => { const xs = ports.filter((x) => x.dir === d); if (xs.length) out.push("    " + pad(dirName[d], 21) + ": " + xs.map((x) => x.ifk).sort(ifSort).join(",")); });
      }
      if (vl.length) {
        out.push("Source VLANs             :");
        ["rx", "tx", "both"].forEach((d) => { const xs = vl.filter((x) => x.dir === d); if (xs.length) out.push("    " + pad(dirName[d], 21) + ": " + fmtVlans(xs.map((x) => x.vlan).sort((a, b) => a - b))); });
      }
      if (m.dst) out.push("Destination Ports        : " + m.dst, "    Encapsulation        : Native", "          Ingress        : Disabled");
      out.push("");
    });
    if (only && !st.mon[only]) return ["% Session " + only + " is not configured"]; // 演習用の表示
    return out;
  }
  const isMonDst = (st, k) => Object.values(st.mon || {}).some((m) => m.dst === k);
  function monLines(st) {
    const out = [];
    Object.keys(st.mon).map(Number).sort((a, b) => a - b).forEach((n) => {
      const m = st.mon[n];
      m.src.forEach((x) => out.push("monitor session " + n + " source " + (x.ifk ? "interface " + longIf(x.ifk) : "vlan " + x.vlan) + (x.dir === "both" ? "" : " " + x.dir)));
      if (m.dst) out.push("monitor session " + n + " destination interface " + longIf(m.dst));
    });
    if (out.length) out.push("!");
    return out;
  }
  const SPAN_DEFS = [
    ["user priv", "show monitor", (c) => c.out(showMonitor(c.st)), "sw"],
    ["user priv", "show monitor session all", (c) => c.out(showMonitor(c.st)), "sw"],
    ["user priv", "show monitor session <msess>", (c) => c.out(showMonitor(c.st, c.args[0])), "sw"],
    ["config", "monitor session <msess> source interface <if>", (c) => monSrc(c, { ifk: c.args[1], dir: "both" }), "sw"],
    ["config", "monitor session <msess> source interface <if> (rx|tx|both)", (c) => monSrc(c, { ifk: c.args[1], dir: c.cmd.ctx.split(" ").pop() }), "sw"],
    ["config", "monitor session <msess> source vlan <vlan>", (c) => monSrc(c, { vlan: c.args[1], dir: "both" }), "sw"],
    ["config", "monitor session <msess> source vlan <vlan> (rx|tx|both)", (c) => monSrc(c, { vlan: c.args[1], dir: c.cmd.ctx.split(" ").pop() }), "sw"],
    ["config", "monitor session <msess> destination interface <if>", (c) => {
      const n = c.args[0], k = c.args[1], m = monSession(c.st, n);
      if (m.src.some((x) => x.ifk === k)) { c.out(["% Interface " + k + " is already a source port for session " + n]); return; }
      const other = Object.keys(c.st.mon).find((x) => +x !== n && c.st.mon[x].dst === k);
      if (other) { c.out(["% Interface " + k + " is already a destination port for session " + other]); return; }
      m.dst = k;
    }, "sw"],
    ["config", "no monitor session <msess>", (c) => delete c.st.mon[c.args[0]], "sw"],
    ["config", "no monitor session <msess> source interface <if>", (c) => { const m = c.st.mon[c.args[0]]; if (m) m.src = m.src.filter((x) => x.ifk !== c.args[1]); }, "sw"],
    ["config", "no monitor session <msess> destination interface <if>", (c) => { const m = c.st.mon[c.args[0]]; if (m && m.dst === c.args[1]) m.dst = null; }, "sw"],
  ];

  // ---------------------------------------------------------------- ルータ: インタフェースの up・down のログ
  function ifLogs(st, log) {
    Object.keys(st.ifs).filter((k) => k.startsWith("Gi")).sort(ifSortBrief).forEach((k) => {
      const c = st.ifs[k];
      const now = c.shut ? "admin" : linkUp(st, k) ? "up" : "down";
      const prev = st.ifState[k];
      st.ifState[k] = now;
      if (prev == null || prev === now) return;
      const L = longIf(k);
      if (now === "admin") log("%LINK-5-CHANGED: Interface " + L + ", changed state to administratively down");
      else log("%LINK-3-UPDOWN: Interface " + L + ", changed state to " + now);
      if (prev === "up" || now === "up") log("%LINEPROTO-5-UPDOWN: Line protocol on Interface " + L + ", changed state to " + (now === "up" ? "up" : "down"));
    });
  }

  // ---------------------------------------------------------------- ルータ: EEM（アプレット）
  // ログがパターンに一致したら（event syslog）、または event manager run で（event none）、action をラベルの順に実行する
  function eemMatch(pattern, line) {
    try { return new RegExp(pattern).test(line); } catch (e) { return line.includes(pattern); }
  }
  // action はラベルを「文字」として並べる（IOS と同じ。10 は 2 より前に来る）
  const eemLabels = (a) => Object.keys(a.actions).sort();
  function eemExec(st, name, logs) {
    const a = st.applets[name];
    const save = { mode: st.mode, ctx: st.ctx, range: st.range, pending: st.pending };
    st.mode = "user"; st.ctx = null; st.range = false; st.pending = null; // EEM の CLI はユーザ EXEC から始まる
    const T = CMDS[st.dev];
    const res = [];
    eemLabels(a).forEach((lb) => {
      const x = a.actions[lb];
      if (x.kind === "syslog") {
        const m = "%HA_EM-6-LOG: " + name + ": " + x.text;
        logs.push(m);
        st.eemSaid.push(m);
        res.push({ lb, ok: true });
        return;
      }
      const tokens = tokenize(x.text);
      let r = matchCmd(tokens, T[st.mode] || []);
      if (!r.ok && CONFIG_MODES.includes(st.mode) && st.mode !== "config") {
        const r2 = matchCmd(tokens, T.config);
        if (r2.ok) { st.mode = "config"; st.ctx = null; r = r2; }
      }
      if (!r.ok) { res.push({ lb, ok: false, mode: st.mode }); return; }
      r.cmd.run({ st, args: r.args, cmd: r.cmd, out: () => {}, log: (m) => logs.push(m.replace("by console", "by vty0 (EEM:" + name + ")")), confirm: () => {} });
      res.push({ lb, ok: true });
    });
    Object.assign(st, save);
    st.eemHist.push({ name, type: a.ev ? a.ev.type : "none", ok: res.every((x) => x.ok), res });
  }
  function eemRun(st, logs) {
    const names = Object.keys(st.applets || {});
    if (!names.length) return false;
    let fired = false;
    logs.slice().forEach((line) => names.forEach((n) => {
      const a = st.applets[n];
      if (!a || !a.ev || a.ev.type !== "syslog" || !eemMatch(a.ev.pattern, line)) return;
      eemExec(st, n, logs);
      fired = true;
    }));
    return fired;
  }
  function eemLines(st) {
    const out = [];
    Object.keys(st.applets).forEach((n) => {
      const a = st.applets[n];
      out.push("event manager applet " + n);
      if (a.desc) out.push(" description " + a.desc);
      if (a.ev) out.push(a.ev.type === "syslog" ? ' event syslog pattern "' + a.ev.pattern + '"' : " event none");
      eemLabels(a).forEach((lb) => { const x = a.actions[lb]; out.push(" action " + lb + (x.kind === "syslog" ? ' syslog msg "' : ' cli command "') + x.text + '"'); });
      out.push("!");
    });
    return out;
  }
  function showEemPolicy(st) {
    const out = ["No.  Class     Type    Event Type          Trap  Time Registered           Name"];
    Object.keys(st.applets).forEach((n, i) => {
      const a = st.applets[n];
      out.push(pad(i + 1, 5) + pad("applet", 10) + pad("user", 8) + pad(a.ev ? a.ev.type : "-", 20) + pad("Off", 6) + pad("Mon Dec 1 12:00:00 2026", 25) + n);
      if (a.ev && a.ev.type === "syslog") out.push(" pattern {" + a.ev.pattern + "}");
      out.push(" maxrun 20.000");
      eemLabels(a).forEach((lb) => { const x = a.actions[lb]; out.push(" action " + lb + (x.kind === "syslog" ? ' syslog msg "' : ' cli command "') + x.text + '"'); });
      out.push("");
    });
    return out;
  }
  function showEemHist(st) {
    const out = ["No.  Job Id Proc Status   Time of Event            Event Type          Name"];
    st.eemHist.forEach((h, i) => out.push(pad(i + 1, 5) + pad(i + 1, 7) + pad("Actv", 5) + pad(h.ok ? "success" : "failure", 9) + pad("Mon Dec 1 12:0" + Math.min(9, i + 1) + ":05 2026", 25) + pad(h.type, 20) + "applet: " + h.name));
    return out;
  }
  const EEM_DEFS = [
    ["user priv", "show event manager policy registered", (c) => c.out(showEemPolicy(c.st)), "rt"],
    ["user priv", "show event manager history events", (c) => c.out(showEemHist(c.st)), "rt"],
    ["priv", "event manager run <word>", (c) => {
      const a = c.st.applets[c.args[0]];
      if (!a || !a.ev || a.ev.type !== "none") { c.out(["EEM policy " + c.args[0] + " not registered with event none Event Detector"]); return; }
      const logs = [];
      eemExec(c.st, c.args[0], logs);
      logs.forEach((m) => c.log(m));
    }, "rt"],
    ["config", "event manager applet <word>", (c) => {
      c.st.applets[c.args[0]] = c.st.applets[c.args[0]] || { ev: null, actions: {}, desc: "" };
      c.st.mode = "applet"; c.st.ctx = c.args[0];
    }, "rt"],
    ["config", "no event manager applet <word>", (c) => delete c.st.applets[c.args[0]], "rt"],
    ["applet", "event syslog pattern <qline>", (c) => (c.st.applets[c.st.ctx].ev = { type: "syslog", pattern: c.args[0] }), "rt"],
    ["applet", "event none", (c) => (c.st.applets[c.st.ctx].ev = { type: "none" }), "rt"],
    ["applet", "action <elabel> cli command <qline>", (c) => (c.st.applets[c.st.ctx].actions[c.args[0]] = { kind: "cli", text: c.args[1] }), "rt"],
    ["applet", "action <elabel> syslog msg <qline>", (c) => (c.st.applets[c.st.ctx].actions[c.args[0]] = { kind: "syslog", text: c.args[1] }), "rt"],
    ["applet", "no action <elabel>", (c) => delete c.st.applets[c.st.ctx].actions[c.args[0]], "rt"],
    ["applet", "description <line>", (c) => (c.st.applets[c.st.ctx].desc = c.args[0]), "rt"],
  ];
  ROUTER_DEFS.push(...EEM_DEFS);

  // ルータの動きから出るログ（隣接の変化、エリアの不一致、BGP の接続）
  function routerLogs(st, log) {
    ifLogs(st, log);
    if (st.ospf) st.lastPid = st.ospf.pid;
    const pid = st.lastPid;
    const now = new Map();
    ospfAdj(st).forEach((n) => {
      const key = n.k + "|" + n.p.rid;
      if (n.full) now.set(key, n);
      const ak = "area:" + n.k;
      if (n.fail === "area") {
        if (!st.warned.has(ak)) {
          log("%OSPF-4-ERRRCV: Received invalid packet: mismatched area ID" + (areaNum(n.p.area) === 0 ? " from backbone area" : ",") + " from " + n.p.ip + ", " + longIf(n.k));
          st.warned.add(ak);
        }
      } else st.warned.delete(ak);
    });
    if (st.ospfRestart) {
      st.adjUp.forEach((key) => { const [k, rid] = key.split("|"); log("%OSPF-5-ADJCHG: Process " + pid + ", Nbr " + rid + " on " + longIf(k) + " from FULL to DOWN, Neighbor Down: Interface down or detached"); });
      st.adjUp.clear();
      st.ospfRestart = false;
    }
    [...st.adjUp].forEach((key) => {
      if (now.has(key)) return;
      const [k, rid] = key.split("|");
      log("%OSPF-5-ADJCHG: Process " + pid + ", Nbr " + rid + " on " + longIf(k) + " from FULL to DOWN, Neighbor Down: Interface down or detached");
      st.adjUp.delete(key);
    });
    now.forEach((n, key) => {
      if (st.adjUp.has(key)) return;
      log("%OSPF-5-ADJCHG: Process " + pid + ", Nbr " + n.p.rid + " on " + longIf(n.k) + " from LOADING to FULL, Loading Done");
      st.adjUp.add(key);
    });
    const hex = (as) => as.toString(16).toUpperCase().padStart(4, "0");
    const est = new Set();
    bgpPeers(st).forEach((p) => {
      const nk = "bgpn:" + p.ip + ":" + p.why + ":" + p.nb.remoteAs + ":" + st.bgp.asn;
      if (p.state === "Established") est.add(p.ip);
      if (p.why && !st.warned.has(nk)) {
        if (p.why === "sent") log("%BGP-3-NOTIFICATION: sent to neighbor " + p.ip + " passive 2/2 (peer in wrong AS) 2 bytes " + hex(p.link.as));
        else log("%BGP-3-NOTIFICATION: received from neighbor " + p.ip + " active 2/2 (peer in wrong AS) 2 bytes " + hex(st.bgp.asn));
        st.warned.add(nk);
      }
    });
    est.forEach((ip) => { if (!st.bgpUp.has(ip)) { log("%BGP-5-ADJCHANGE: neighbor " + ip + " Up"); st.bgpUp.add(ip); } });
    [...st.bgpUp].forEach((ip) => { if (!est.has(ip)) { log("%BGP-5-ADJCHANGE: neighbor " + ip + " Down Neighbor deleted"); st.bgpUp.delete(ip); } });
    eigrpLogs(st, log);
    slaRun(st);
    trackLogs(st, log);
    if (st.statics.length) { const d = rib(st).find((r) => r.len === 0 && r.via); if (d) (st.seenDefault = st.seenDefault || new Set()).add(d.via[0].ip); }
    hsrpLogs(st, log);
    virtLogs(st, log);
  }

  // ---------------------------------------------------------------- コマンドの定義
  // run(c) の c: { st, args, out(lines), ctx(インタフェースの一覧) }
  function forIfs(c, fn) {
    c.st.ctx.forEach((k) => {
      fn(c.st.ifs[k], k);
      // Port-channel に入れた設定は、メンバーにも反映する
      if (k.startsWith("Po")) membersOf(c.st, k).forEach((m) => fn(c.st.ifs[m], m, true));
    });
  }
  function l2(fn) {
    return (c) => {
      const bad = c.st.ctx.find((k) => {
        const ifc = c.st.ifs[k];
        return fn.check && fn.check(ifc, c.args);
      });
      if (bad) { c.out([fn.check(c.st.ifs[bad], c.args, bad)]); return; }
      forIfs(c, (ifc, k, member) => fn(ifc, c.args, c, k, member));
    };
  }
  function dynNonegoErr(k) {
    return "Command rejected: Conflict between 'nonegotiate' and 'dynamic' status on this interface: " + k;
  }

  const SHOWS = [
    ["user priv", "show interfaces trunk", (c) => c.out(showIfTrunk(c.st))],
    ["user priv", "show interfaces <if> switchport", (c) => c.out(showSwitchport(c.st, c.args[0]))],
    ["user priv", "show vlan brief", (c) => c.out(showVlanBrief(c.st))],
    ["user priv", "show vlan", (c) => c.out(showVlanBrief(c.st))],
    ["user priv", "show etherchannel summary", (c) => c.out(showEtherchannel(c.st))],
    ["user priv", "show spanning-tree", (c) => c.out(showStp(c.st))],
    ["user priv", "show spanning-tree vlan <vlan>", (c) => c.out(showStp(c.st, c.args[0]))],
    ["priv", "show running-config", (c) => c.out(c.st.dev === "rt" ? showRunRouter(c.st) : showRun(c.st))],
    ["priv", "show running-config interface <if>", (c) => c.out(showRunIf(c.st, c.args[0]))],
  ];

  const DEFS = SHOWS.concat([
    ["user", "enable", (c) => (c.st.mode = "priv")],
    ["user", "exit", () => {}],
    ["priv", "disable", (c) => (c.st.mode = "user")],
    ["priv", "exit", (c) => (c.st.mode = "user")],
    ["priv", "configure terminal", (c) => { c.st.mode = "config"; c.out(["Enter configuration commands, one per line.  End with CNTL/Z."]); }],
    ["priv", "write memory", (c) => c.out(["Building configuration...", "[OK]"])],
    ["priv", "write", (c) => c.out(["Building configuration...", "[OK]"])],
    ["priv", "copy running-config startup-config", (c) => c.out(["Destination filename [startup-config]? ", "Building configuration...", "[OK]"])],

    ["config if vlan rospf rbgp nacls nacle line vrfdef ipvrf vrfaf reigrp track cmap pmap pmapc cp sla slaecho applet", "end", (c) => endConfig(c)],
    ["config", "exit", (c) => endConfig(c)],
    ["if vlan rospf rbgp nacls nacle line vrfdef ipvrf reigrp track cmap pmap cp sla slaecho applet", "exit", (c) => { c.st.mode = "config"; c.st.ctx = null; }],
    ["config", "hostname <word>", (c) => (c.st.host = c.args[0])],
    ["config", "vlan <vlans>", (c) => {
      c.args[0].forEach((v) => { if (!c.st.vlans.has(v)) c.st.vlans.set(v, vlanName(v)); });
      c.st.mode = "vlan"; c.st.ctx = c.args[0];
    }],
    ["config", "no vlan <vlans>", (c) => {
      if (c.args[0].includes(1)) { c.out(["%Default VLAN 1 may not be deleted."]); return; }
      c.args[0].forEach((v) => c.st.vlans.delete(v));
    }],
    ["config", "interface <if>", (c) => {
      const k = c.args[0];
      if (!c.st.ifs[k]) c.st.ifs[k] = newIf();
      c.st.mode = "if"; c.st.ctx = [k]; c.st.range = false;
    }],
    ["config", "interface range <range>", (c) => {
      const ks = c.args[0];
      const missing = ks.find((k) => !c.st.ifs[k]);
      if (missing) { c.out(["% Command rejected: " + longIf(missing) + " does not exist."]); return; }
      c.st.mode = "if"; c.st.ctx = ks; c.st.range = true;
    }],
    ["config", "spanning-tree mode (pvst|rapid-pvst|mst)", (c) => (c.st.stp.mode = c.cmd.ctx.split(" ").pop())],
    ["config", "spanning-tree vlan <vlans> priority <prio>", (c) => {
      const p = c.args[1];
      if (p % 4096) {
        c.out(["% Bridge Priority must be in increments of 4096.", "% Allowed values are:",
          "  0     4096  8192  12288 16384 20480 24576 28672", "  32768 36864 40960 45056 49152 53248 57344 61440"]);
        return;
      }
      c.args[0].forEach((v) => (c.st.stp.prio[v] = p));
    }],
    ["config", "spanning-tree vlan <vlans> root (primary|secondary)", (c) => {
      const sec = c.cmd.ctx.endsWith("secondary");
      c.args[0].forEach((v) => (c.st.stp.prio[v] = rootPrimary(c.st, v, sec)));
    }],
    ["config", "no spanning-tree vlan <vlans> priority", (c) => c.args[0].forEach((v) => delete c.st.stp.prio[v])],
    ["config", "no spanning-tree vlan <vlans> root", (c) => c.args[0].forEach((v) => delete c.st.stp.prio[v])],

    ["vlan", "name <word>", (c) => c.st.ctx.forEach((v) => c.st.vlans.set(v, c.args[0]))],
    ["vlan", "no name", (c) => c.st.ctx.forEach((v) => c.st.vlans.set(v, vlanName(v)))],

    ["if", "switchport mode (access|trunk)", l2(Object.assign((ifc, a, c) => (ifc.mode = c.cmd.ctx.split(" ").pop()), {}))],
    ["if", "switchport mode dynamic (auto|desirable)", l2(Object.assign((ifc, a, c) => {
      const m = "dynamic " + c.cmd.ctx.split(" ").pop();
      ifc.mode = m === "dynamic auto" ? null : m;
    }, { check: (ifc, a, k) => ifc.nonego && dynNonegoErr(k || "") }))],
    ["if", "no switchport mode", l2((ifc) => (ifc.mode = null))],
    ["if", "switchport access vlan <vlan>", (c) => {
      const v = c.args[0];
      if (!c.st.vlans.has(v)) { c.out(["% Access VLAN does not exist. Creating vlan " + v]); c.st.vlans.set(v, vlanName(v)); }
      forIfs(c, (ifc) => (ifc.access = v));
    }],
    ["if", "no switchport access vlan", l2((ifc) => (ifc.access = 1))],
    ["if", "switchport trunk encapsulation (dot1q|negotiate)", l2((ifc, a, c) => (ifc.encap = c.cmd.ctx.split(" ").pop()))],
    ["if", "switchport trunk native vlan <vlan>", l2((ifc, a) => (ifc.native = a[0]))],
    ["if", "no switchport trunk native vlan", l2((ifc) => (ifc.native = 1))],
    ["if", "switchport trunk allowed vlan <vlans>", l2((ifc, a) => (ifc.allowed = [...a[0]]))],
    ["if", "switchport trunk allowed vlan add <vlans>", l2((ifc, a) => {
      if (ifc.allowed != null) ifc.allowed = [...new Set(ifc.allowed.concat(a[0]))].sort((x, y) => x - y);
    })],
    ["if", "switchport trunk allowed vlan remove <vlans>", l2((ifc, a) => {
      const base = ifc.allowed == null ? Array.from({ length: VLAN_MAX }, (_, i) => i + 1) : ifc.allowed;
      ifc.allowed = base.filter((v) => !a[0].includes(v));
    })],
    ["if", "switchport trunk allowed vlan except <vlans>", l2((ifc, a) => {
      ifc.allowed = Array.from({ length: VLAN_MAX }, (_, i) => i + 1).filter((v) => !a[0].includes(v));
    })],
    ["if", "switchport trunk allowed vlan all", l2((ifc) => (ifc.allowed = null))],
    ["if", "switchport trunk allowed vlan none", l2((ifc) => (ifc.allowed = []))],
    ["if", "no switchport trunk allowed vlan", l2((ifc) => (ifc.allowed = null))],
    ["if", "switchport nonegotiate", l2(Object.assign((ifc) => (ifc.nonego = true), {
      check: (ifc, a, k) => adminMode(ifc).startsWith("dynamic") && dynNonegoErr(k || ""),
    }))],
    ["if", "no switchport nonegotiate", l2((ifc) => (ifc.nonego = false))],
    ["if", "channel-group <grp> mode (active|passive|on|desirable|auto)", (c) => channelGroup(c)],
    ["if", "no channel-group", (c) => c.st.ctx.forEach((k) => { const i = c.st.ifs[k]; i.group = null; i.gmode = null; })],
    ["if", "shutdown", (c) => c.st.ctx.forEach((k) => { c.st.ifs[k].shut = true; c.st.ifs[k].errdis = null; })], // shutdown → no shutdown で err-disabled から戻る
    ["if", "no shutdown", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].shut = false))],
    ["if", "description <line>", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].desc = c.args[0]))],
    ["if", "no description", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].desc = ""))],
    ["if", "spanning-tree portfast", (c) => {
      c.out(["%Warning: portfast should only be enabled on ports connected to a single", " host. Connecting hubs, concentrators, switches, bridges, etc... to this", " interface  when portfast is enabled, can cause temporary bridging loops.", " Use with CAUTION", ""]);
      c.st.ctx.forEach((k) => {
        c.st.ifs[k].portfast = true;
        if (adminMode(c.st.ifs[k]) !== "access") c.out(["%Portfast has been configured on " + longIf(k) + " but will only", " have effect when the interface is in a non-trunking mode."]);
      });
    }],
    ["if", "no spanning-tree portfast", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].portfast = false))],
    ["if", "spanning-tree bpduguard enable", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].bpduguard = true))],
    ["if", "no spanning-tree bpduguard", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].bpduguard = null))],
    ["if", "spanning-tree bpduguard disable", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].bpduguard = false))],
    ["if", "spanning-tree guard root", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].guard = "root"))],
    ["if", "spanning-tree guard none", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].guard = null))],
    ["if", "no spanning-tree guard", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].guard = null))],
    ["if", "spanning-tree cost <stpcost>", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].stpCost = c.args[0]))],
    ["if", "no spanning-tree cost", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].stpCost = null))],
    ["if", "spanning-tree vlan <vlans> cost <stpcost>", (c) => c.st.ctx.forEach((k) => c.args[0].forEach((v) => (c.st.ifs[k].stpVlanCost[v] = c.args[1])))],
    ["if", "no spanning-tree vlan <vlans> cost", (c) => c.st.ctx.forEach((k) => c.args[0].forEach((v) => delete c.st.ifs[k].stpVlanCost[v]))],
    ["if", "spanning-tree port-priority <pprio>", (c) => { if (portPrioBad(c, c.args[0])) return; c.st.ctx.forEach((k) => (c.st.ifs[k].stpPrio = c.args[0])); }],
    ["if", "no spanning-tree port-priority", (c) => c.st.ctx.forEach((k) => (c.st.ifs[k].stpPrio = null))],
    ["if", "spanning-tree vlan <vlans> port-priority <pprio>", (c) => { if (portPrioBad(c, c.args[1])) return; c.st.ctx.forEach((k) => c.args[0].forEach((v) => (c.st.ifs[k].stpVlanPrio[v] = c.args[1]))); }],
    ["if", "no spanning-tree vlan <vlans> port-priority", (c) => c.st.ctx.forEach((k) => c.args[0].forEach((v) => delete c.st.ifs[k].stpVlanPrio[v]))],
    ["config", "spanning-tree portfast default", (c) => { c.st.stp.portfastDefault = true; c.out(["%Warning: this command enables portfast by default on all interfaces. You", " should now disable portfast explicitly on switched ports leading to hubs,", " switches and bridges as they may create temporary bridging loops."]); }],
    ["config", "no spanning-tree portfast default", (c) => (c.st.stp.portfastDefault = false)],
    ["config", "spanning-tree portfast bpduguard default", (c) => (c.st.stp.bpduguardDefault = true)],
    ["config", "no spanning-tree portfast bpduguard default", (c) => (c.st.stp.bpduguardDefault = false)],
    ["config", "errdisable recovery cause bpduguard", (c) => (c.st.errRecovery = true)],
    ["config", "no errdisable recovery cause bpduguard", (c) => (c.st.errRecovery = false)],
    ["user priv", "show interfaces status", (c) => c.out(showIfStatus(c.st))],
    ["user priv", "show interfaces status err-disabled", (c) => c.out(showIfStatus(c.st, true))],
    ["user priv", "show spanning-tree summary", (c) => c.out(showStpSummary(c.st))],
    ["user priv", "show spanning-tree inconsistentports", (c) => c.out(showStpInconsistent(c.st))],
  ]);

  function portPrioBad(c, n) {
    if (n % 16 === 0) return false;
    c.out(["% Port Priority in increments of 16 is required", "% Allowed values are:", "  0   16  32  48  64  80  96  112 128 144 160 176 192 208 224 240"]);
    return true;
  }

  function endConfig(c) {
    c.st.mode = "priv";
    c.st.ctx = null;
    c.log("%SYS-5-CONFIG_I: Configured from console by console");
  }

  function channelGroup(c) {
    const st = c.st, g = c.args[0], mode = c.cmd.ctx.split(" ").pop();
    const po = st.ctx.find((k) => k.startsWith("Po"));
    if (po) { c.out(["% channel-group は物理インタフェース（GigabitEthernet）で設定します"]); return; }
    for (const k of st.ctx) {
      const others = Object.keys(st.ifs).filter((x) => x !== k && x.startsWith("Gi") && st.ifs[x].group === g);
      const clash = others.find((x) => isProto(st.ifs[x].gmode) !== isProto(mode));
      if (clash) {
        c.out(["Command rejected (Channel protocol mismatch for interface " + longIf(k) + " in group " + g + "): the interface can not be added to the channel group"]);
        continue;
      }
      const pk = "Po" + g;
      if (!st.ifs[pk]) {
        st.ifs[pk] = newIf();
        copyL2(st.ifs[k], st.ifs[pk]);
        c.out(["Creating a port-channel interface Port-channel " + g]);
      } else {
        copyL2(st.ifs[pk], st.ifs[k]);
      }
      st.ifs[k].group = g;
      st.ifs[k].gmode = mode;
    }
  }

  const CMDS = { sw: compile(DEFS.concat(SPAN_DEFS), "sw"), rt: compile(DEFS.concat(ROUTER_DEFS), "rt") };
  const CONFIG_MODES = ["config", "if", "vlan", "rospf", "rbgp", "nacls", "nacle", "line", "vrfdef", "ipvrf", "vrfaf", "reigrp", "track", "cmap", "pmap", "pmapc", "cp", "sla", "slaecho", "applet"];

  // ---------------------------------------------------------------- 機器の動きから出るログ
  function afterCommand(st, log) {
    if (st.dev === "rt") { routerLogs(st, log); return; }
    // BPDU ガード: 先にスイッチ（BPDU を出す機器）がいるポートは err-disabled にする
    Object.keys(st.links).sort(ifSort).forEach((k) => {
      const c = st.ifs[k], link = st.links[k];
      if (!c || c.shut || c.errdis || !link.peer || !st.bridges[link.peer] || !bpduguardOn(st, k)) return;
      log("%SPANTREE-2-BLOCK_BPDUGUARD: Received BPDU on port " + longIf(k) + " with BPDU Guard enabled. Disabling port.");
      log("%PM-4-ERR_DISABLE: bpduguard error detected on " + k + ", putting " + k + " in err-disable state");
      c.errdis = "bpduguard";
    });
    // ルートガード: より強い BPDU を受けたポートを止めたとき・戻したとき
    [...st.vlans.keys()].forEach((v) => {
      const x = stpVlan(st, v);
      const tag = "VLAN" + String(v).padStart(4, "0");
      Object.keys(st.ifs).forEach((k) => {
        const key = "rg:" + k + ":" + v;
        const inc = !!x && x.ports.some((p) => p.k === k && p.inc);
        if (inc && !st.warned.has(key)) { log("%SPANTREE-2-ROOTGUARD_BLOCK: Root guard blocking port " + longIf(k) + " on " + tag + "."); st.warned.add(key); }
        if (!inc && st.warned.has(key)) { log("%SPANTREE-2-ROOTGUARD_UNBLOCK: Root guard unblocking port " + longIf(k) + " on " + tag + "."); st.warned.delete(key); }
      });
    });
    logicalPorts(st).forEach((k) => {
      const link = peerLink(st, k);
      if (!link || link.native == null) return;
      const key = "native:" + k;
      const mismatch = opTrunk(st, k) && st.ifs[k].native !== link.native;
      if (mismatch && !st.warned.has(key)) {
        log("%CDP-4-NATIVE_VLAN_MISMATCH: Native VLAN mismatch discovered on " + longIf(k) + " (" + st.ifs[k].native + "), with " + link.peer + " " + longIf(link.peerIf || k) + " (" + link.native + ").");
        st.warned.add(key);
      }
      if (!mismatch) st.warned.delete(key);
    });
  }


  // ---------------------------------------------------------------- 複数の機器（ワールド）
  // 演習の中の機器（lab.devices）を、メインの機器と同じように動かす。
  // 機器どうしのつながり（lab.conns）から、各機器の「隣の様子」（links・bridges）を、隣の設定をもとに毎回作り直す。
  function newWorld(lab) {
    const main = lab.host || (lab.device === "router" ? "R1" : "SW1");
    const names = [main].concat(Object.keys(lab.devices || {}));
    const devs = {};
    names.forEach((n) => (devs[n] = newState(lab, n === main ? null : n)));
    const w = { main, names, devs, conns: lab.conns || [], hsrpActive: {}, hsrpHist: {} };
    names.forEach((n) => (devs[n].world = w));
    syncWorld(w);
    // 最初からできている隣接などは、ログを出さずに覚えておく（エリアの不一致などは、最初のコマンドのあとに出す）
    names.forEach((n) => { afterCommand(devs[n], () => {}); devs[n].warned.clear(); });
    syncWorld(w);
    return w;
  }

  function syncWorld(w) {
    Object.values(w.devs).forEach((st) => Object.keys(st.ifs).forEach((k) => { if (k.startsWith("Tu")) st.ifs[k].recur = false; }));
    syncWorldOnce(w);
    // 再帰ルーティング: トンネルの宛先への経路が、そのトンネル自身を通るようになったら、トンネルを落とす
    let again = false;
    Object.values(w.devs).forEach((st) => {
      if (st.dev !== "rt") return;
      Object.keys(st.ifs).filter((k) => k.startsWith("Tu")).forEach((k) => {
        const c = st.ifs[k];
        if (!linkUp(st, k)) return;
        const r = lookup(st, c.tun.dst);
        if (r && r.via && r.via.some((v) => v.ifk === k)) { c.recur = true; again = true; }
      });
    });
    if (again) syncWorldOnce(w);
  }
  function syncWorldOnce(w) {
    const D = w.devs;
    Object.values(D).forEach((st) => {
      st.links = {};
      Object.keys(st.baseLinks).forEach((k) => (st.links[k] = Object.assign({}, st.baseLinks[k])));
      st.bridges = Object.assign({}, st.baseBridges);
    });
    // 1. つながっている相手のポートの設定を、こちらから見た「隣の様子」にする
    const pair = (me, p, peer, q) => {
      const pc = peer.ifs[q];
      if (!pc || pc.shut || pc.errdis || (me.ifs[p] && (me.ifs[p].shut || me.ifs[p].errdis))) { if (!me.baseLinks[p]) delete me.links[p]; return; }
      const L = (me.links[p] = Object.assign(me.links[p] || {}, { peer: peer.host, peerIf: q, live: true }));
      if (pc.ip) L.ip = pc.ip.addr;
      if (peer.dev === "sw") {
        L.mode = pc.mode || "dynamic auto";
        L.nonego = !!pc.nonego;
        L.native = pc.native;
        L.chan = pc.group ? pc.gmode : null;
        me.bridges[peer.host] = { mac: peer.mac, prio: Object.assign({}, peer.stp.prio), live: true };
      }
    };
    w.conns.forEach(([a, pa, b, pb]) => { pair(D[a], pa, D[b], pb); pair(D[b], pb, D[a], pa); });
    w.tconns = tunnelPairs(w);
    w.tconns.forEach(([a, pa, b, pb]) => { pair(D[a], pa, D[b], pb); pair(D[b], pb, D[a], pa); });

    // 2. STP: 各スイッチが「知っているルートとそこまでのコスト」を隣に伝え合う。ルートガードのポートでは受け付けない
    const sws = w.names.filter((n) => D[n].dev === "sw");
    if (sws.length > 1) {
      const vlans = new Set();
      sws.forEach((n) => D[n].vlans.forEach((_, v) => vlans.add(v)));
      const carries = (st, k, v) => linkUp(st, k) && (opTrunk(st, k) ? allowedHas(st.ifs[k], v) && st.vlans.has(v) : (st.ifs[k].access || 1) === v);
      vlans.forEach((v) => {
        const adj = {};
        sws.forEach((n) => (adj[n] = []));
        w.conns.forEach(([a, pa, b, pb]) => {
          if (!adj[a] || !adj[b] || !carries(D[a], pa, v) || !carries(D[b], pb, v)) return;
          adj[a].push({ to: b, cost: portCost(D[a].ifs[pa], pa, v), guard: D[a].ifs[pa].guard === "root" });
          adj[b].push({ to: a, cost: portCost(D[b].ifs[pb], pb, v), guard: D[b].ifs[pb].guard === "root" });
        });
        let best = {};
        sws.forEach((n) => (best[n] = { root: bidOf(D[n], v), cost: 0 }));
        for (let i = 0; i < sws.length + 2; i++) {
          const next = {};
          sws.forEach((n) => {
            let b = { root: bidOf(D[n], v), cost: 0 };
            adj[n].forEach((e) => {
              if (e.guard) return;
              const c = { root: best[e.to].root, cost: best[e.to].cost + e.cost };
              const r = cmpBid(c.root, b.root);
              if (r < 0 || (r === 0 && c.cost < b.cost)) b = c;
            });
            next[n] = b;
          });
          best = next;
        }
        sws.forEach((n) => sws.forEach((m) => {
          const br = D[n].bridges[m];
          if (br && br.live) { br.advV = br.advV || {}; br.advV[v] = best[m]; }
        }));
      });
    }

    // 3. OSPF: 隣が hello を出しているリンクに、隣のルータの情報と経路を載せる（経路は数回まわして遠くまで伝える）
    const rts = w.names.filter((n) => D[n].dev === "rt");
    const ospfConns = [];
    w.conns.concat(w.tconns).forEach(([a, pa, b, pb]) => {
      if (D[a].dev !== "rt" || D[b].dev !== "rt") return;
      ospfConns.push([a, pa, b, pb], [b, pb, a, pa]);
    });
    const own = (e) => (e.ospf && e.ospf.rid ? ospfIfs(e).map((k) => {
      const c = e.ifs[k], len = k.startsWith("Lo") ? 32 : ifLen(c);
      return { net: netOf(c.ip.addr, len), len, cost: ospfCost(e, k) };
    }) : []);
    const learned = {};
    rts.forEach((n) => (learned[n] = []));
    const setOspf = () => ospfConns.forEach(([m, p, e, q]) => {
      const me = D[m], peer = D[e], L = me.links[p];
      if (!L) return;
      delete L.ospf;
      const a = ospfArea(peer, q);
      if (!a || isPassive(peer, q) || !peer.ospf.rid) return;
      const c = peer.ifs[q];
      const routes = {};
      own(peer).concat(learned[e]).forEach((r) => { const key = r.net + "/" + r.len; if (!routes[key] || r.cost < routes[key].cost) routes[key] = r; });
      L.ospf = { rid: peer.ospf.rid, ip: c.ip.addr, len: ifLen(c), area: a.area, hello: helloOf(c), dead: deadOf(c), prio: c.ospfPrio != null ? c.ospfPrio : 1, net: ospfNetType(peer, q) === "POINT_TO_POINT" ? "point-to-point" : c.ospfNet, routes: Object.values(routes) };
    });
    setOspf();
    for (let i = 0; i < rts.length + 1; i++) {
      rts.forEach((n) => (learned[n] = ospfRoutes(D[n]).map((r) => ({ net: r.net, len: r.len, cost: r.metric, type: r.code }))));
      setOspf();
    }

    // 3b. EIGRP
    const eLearned = {};
    rts.forEach((n) => (eLearned[n] = []));
    const setEigrp = () => ospfConns.forEach(([m, p, e, q]) => {
      const me = D[m], peer = D[e], L = me.links[p];
      if (!L) return;
      delete L.eigrp;
      if (!peer.eigrp || !eigrpOn(peer, q) || eigrpPassive(peer, q)) return;
      const routes = {};
      eigrpOwn(peer).concat(eLearned[e].filter((r) => !r.via.some((v) => v.ifk === q))).forEach((r) => {
        const key = r.net + "/" + r.len, m2 = eMetric(r.bw, r.dly);
        if (!routes[key] || m2 < eMetric(routes[key].bw, routes[key].dly)) routes[key] = { net: r.net, len: r.len, bw: r.bw, dly: r.dly };
      });
      L.eigrp = { asn: peer.eigrp.asn, ip: peer.ifs[q].ip.addr, rid: eigrpRid(peer), routes: Object.values(routes) };
    });
    setEigrp();
    for (let i = 0; i < rts.length + 1; i++) {
      rts.forEach((n) => (eLearned[n] = eigrpRoutes(D[n])));
      setEigrp();
    }

    // 4. HSRP: 同じ LAN の2台で、どちらが Active かを決める（先に Active の方は、preempt で優先度が高い相手が来るまで譲らない）
    w.conns.forEach(([a, pa, b, pb]) => {
      if (D[a].dev !== "rt" || D[b].dev !== "rt") return;
      const A = D[a], B = D[b], ca = A.ifs[pa], cb = B.ifs[pb];
      const groups = new Set(Object.keys(ca.standby || {}).concat(Object.keys(cb.standby || {})).map(Number));
      groups.forEach((g) => {
        const info = (st, c, k) => {
          const s = c.standby && c.standby[g];
          if (!s || !c.ip || !linkUp(st, k)) return null;
          return { name: st.host, ip: c.ip.addr, prio: hsrpPrio(st, s), preempt: !!s.preempt, vip: s.ip, ver: c.hsrpVersion || 1 };
        };
        let x = info(A, ca, pa), y = info(B, cb, pb);
        if (x && y && x.ver !== y.ver) { y = null; x = null; } // バージョンが違うと互いに見えない（それぞれ Active）
        const key = [a, pa, b, pb, g].join("|");
        const better = (p, q) => p.prio > q.prio || (p.prio === q.prio && ip2n(p.ip) > ip2n(q.ip));
        let cur = w.hsrpActive[key];
        const live = [x, y].filter(Boolean);
        if (!live.some((z) => z.name === cur)) cur = null;
        if (!cur) cur = live.length === 2 ? (better(x, y) ? x.name : y.name) : live.length ? live[0].name : null;
        else if (live.length === 2) {
          const now = live.find((z) => z.name === cur), other = live.find((z) => z.name !== cur);
          if (other.preempt && other.prio > now.prio) cur = other.name;
        }
        w.hsrpActive[key] = cur;
        if (cur) (w.hsrpHist[key] = w.hsrpHist[key] || new Set()).add(cur); // Active になったことのあるルータ（切り替わりを試したかを見る）
        const put = (st, k, me, him) => {
          if (!st.links[k] || !me || !him) return;
          st.links[k].hsrp = { group: g, vip: him.vip || me.vip, ip: him.ip, prio: him.prio, preempt: him.preempt, version: him.ver, forced: cur === me.name ? "Active" : "Standby" };
        };
        put(A, pa, x, y);
        put(B, pb, y, x);
      });
    });
  }


  // 演習の機器の初期設定に使う小さな関数
  function swInit(st, vlans, trunks) {
    Object.entries(vlans).forEach(([v, n]) => st.vlans.set(+v, n));
    trunks.forEach((k) => (st.ifs[k].mode = "trunk"));
    st.stp.mode = "rapid-pvst";
  }
  function ospfInit(st, rid, passive) {
    st.ospf = newOspf(st, 1);
    st.ospf.cfgRid = st.ospf.rid = rid;
    st.ospf.networks.push({ addr: "0.0.0.0", wild: "255.255.255.255", area: "0" });
    (passive || []).forEach((k) => st.ospf.passive.push(k));
  }
  function eigrpInit(st, nets, passive) {
    st.eigrp = newEigrp(100);
    nets.forEach(([addr, wild]) => st.eigrp.networks.push({ addr, wild, classful: false }));
    (passive || []).forEach((k) => st.eigrp.passive.push(k));
  }
  const qosPkt = (dscp) => ({ src: "192.168.1.10", dst: "10.0.0.2", proto: "udp", dport: 0, dscp });
  const outClass = (st, dscp) => { const pm = st.ifs["Gi0/0"].spOut; return pm && st.pmaps[pm] ? classify(st, pm, qosPkt(dscp)) : null; };
  // ---------------------------------------------------------------- 演習
  const has = (arr, list) => arr != null && arr.length === list.length && list.every((v) => arr.includes(v));

  const LABS = {
    trunk: {
      title: "トランクを設定する",
      figure: "<svg viewBox=\"0 0 640 165\" role=\"img\" aria-label=\"SW1のGi1/0/24とSW2のGi1/0/24が1本でつながる構成\"><path class=\"ln\" d=\"M230 79 H410\"/><text class=\"s\" x=\"320\" y=\"30\" text-anchor=\"middle\">この1本をトランクにする</text><rect class=\"sw\" x=\"60\" y=\"50\" width=\"170\" height=\"58\" rx=\"10\"/><text class=\"t\" x=\"145\" y=\"84\" text-anchor=\"middle\">SW1</text><rect class=\"box\" x=\"410\" y=\"50\" width=\"170\" height=\"58\" rx=\"10\"/><text class=\"t\" x=\"495\" y=\"84\" text-anchor=\"middle\">SW2</text><text class=\"s\" x=\"238\" y=\"70\">Gi1/0/24</text><text class=\"s\" x=\"402\" y=\"70\" text-anchor=\"end\">Gi1/0/24</text><text class=\"s\" x=\"145\" y=\"130\" text-anchor=\"middle\">VLAN 10（SALES）・20（DEV）</text><text class=\"s\" x=\"145\" y=\"148\" text-anchor=\"middle\">ここを設定する</text><text class=\"s\" x=\"495\" y=\"130\" text-anchor=\"middle\">トランクに固定・ネイティブ VLAN 99</text><text class=\"s\" x=\"495\" y=\"148\" text-anchor=\"middle\">DTP 停止（nonegotiate）</text></svg>",
      lead: "SW1 の Gi1/0/24 を、SW2 とのトランクにする。",
      facts: [["SW1","VLAN 10（SALES）と 20（DEV）だけがある"],["SW2","Gi1/0/24 はトランクに固定・ネイティブ VLAN 99・DTP 停止（設定済み）"]],
      goals: [
        "VLAN 99 を作り、名前を NATIVE にする",
        "Gi1/0/24 をトランクに固定する",
        "ネイティブ VLAN を 99 にする",
        "トランクで運ぶ VLAN を 10・20・99 だけにする",
        "DTP を止める",
      ],
      devices: {
        SW2: {
          mac: "00a1.0000.0100",
          setup(st) {
            swInit(st, { 10: "SALES", 20: "DEV", 99: "NATIVE" }, ["Gi1/0/24"]);
            Object.assign(st.ifs["Gi1/0/24"], { native: 99, allowed: [10, 20, 99], nonego: true });
          },
        },
      },
      conns: [["SW1", "Gi1/0/24", "SW2", "Gi1/0/24"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.vlans.set(20, "DEV");
      },
      checks: [
        ["VLAN 99 があり、名前が NATIVE", (st) => st.vlans.get(99) === "NATIVE"],
        ["Gi1/0/24 が switchport mode trunk", (st) => st.ifs["Gi1/0/24"].mode === "trunk"],
        ["ネイティブ VLAN が 99", (st) => st.ifs["Gi1/0/24"].native === 99],
        ["許可 VLAN が 10,20,99 だけ", (st) => has(st.ifs["Gi1/0/24"].allowed, [10, 20, 99])],
        ["switchport nonegotiate が入っている", (st) => st.ifs["Gi1/0/24"].nonego],
        ["show interfaces trunk で trunking になっている", (st) => opTrunk(st, "Gi1/0/24")],
      ],
      hint:
        "<p>VLAN は <code>vlan 99</code> で作り、続けて <code>name NATIVE</code>。<br>インタフェースは <code>interface g1/0/24</code> で選ぶ。<br><code>switchport nonegotiate</code> は、<strong>先に mode を trunk にしてから</strong>でないと受け付けられない（dynamic のままだと DTP を止められない）。</p>",
      answer: [
        { dev: "SW1", note: "トランクを設定する", lines: [
          "enable   ! 特権 EXEC モードへ",
          "configure terminal   ! 設定モードへ",
          "vlan 99   ! VLAN 99 を作る",
          " name NATIVE   ! 名前を付ける",
          "interface Gi1/0/24   ! ポートを選ぶ（省略形でよい）",
          " switchport mode trunk   ! トランクに固定",
          " switchport trunk native vlan 99   ! 相手と同じネイティブ VLAN に",
          " switchport trunk allowed vlan 10,20,99   ! 運ぶ VLAN を決める",
          " switchport nonegotiate   ! DTP を止める",
          " end   ! 特権 EXEC モードに戻る",
          "show interfaces trunk   ! trunking になったか確かめる",
        ] },
        { dev: "SW2", note: "タブで SW2 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show interfaces trunk   ! SW2 側も Native vlan 99 で trunking",
        ] },
      ],
    },

    etherchannel: {
      title: "LACP で EtherChannel を組む",
      figure: "<svg viewBox=\"0 0 640 185\" role=\"img\" aria-label=\"SW1とSW2がGi1/0/1とGi1/0/2の2本でつながり、束ねてPort-channel1にする構成\"><path class=\"ln\" d=\"M230 70 H410 M230 104 H410\"/><ellipse class=\"po\" cx=\"320\" cy=\"87\" rx=\"38\" ry=\"32\"/><text class=\"s\" x=\"320\" y=\"30\" text-anchor=\"middle\">2本を束ねて Port-channel1 にする</text><rect class=\"sw\" x=\"60\" y=\"44\" width=\"170\" height=\"86\" rx=\"10\"/><text class=\"t\" x=\"145\" y=\"92\" text-anchor=\"middle\">SW1</text><rect class=\"box\" x=\"410\" y=\"44\" width=\"170\" height=\"86\" rx=\"10\"/><text class=\"t\" x=\"495\" y=\"92\" text-anchor=\"middle\">SW2</text><text class=\"s\" x=\"238\" y=\"63\">Gi1/0/1</text><text class=\"s\" x=\"238\" y=\"120\">Gi1/0/2</text><text class=\"s\" x=\"402\" y=\"63\" text-anchor=\"end\">Gi1/0/1</text><text class=\"s\" x=\"402\" y=\"120\" text-anchor=\"end\">Gi1/0/2</text><text class=\"s\" x=\"145\" y=\"152\" text-anchor=\"middle\">VLAN 10・20</text><text class=\"s\" x=\"145\" y=\"170\" text-anchor=\"middle\">ここを設定する</text><text class=\"s\" x=\"495\" y=\"152\" text-anchor=\"middle\">LACP passive で Po1 にまとめ済み</text><text class=\"s\" x=\"495\" y=\"170\" text-anchor=\"middle\">Po1 はトランク</text></svg>",
      lead: "SW1 と SW2 の間の2本を、LACP で1本に束ねる。",
      facts: [["つなぎ","SW1 の Gi1/0/1・Gi1/0/2 → SW2"],["SW1","VLAN 10・20 がある"],["SW2","2本を LACP の passive で Port-channel1 にまとめ、トランクにしてある"]],
      goals: [
        "Gi1/0/1・Gi1/0/2 を LACP で束ね、Port-channel1 にする",
        "Port-channel1 をトランクに固定する",
        "トランクで運ぶ VLAN を 10・20 だけにする",
      ],
      devices: {
        SW2: {
          mac: "00a1.0000.0100",
          setup(st) {
            swInit(st, { 10: "SALES", 20: "DEV" }, []);
            st.ifs.Po1 = newIf();
            Object.assign(st.ifs.Po1, { mode: "trunk", allowed: [10, 20] });
            ["Gi1/0/1", "Gi1/0/2"].forEach((k) => Object.assign(st.ifs[k], { mode: "trunk", allowed: [10, 20], group: 1, gmode: "passive" }));
          },
        },
      },
      conns: [["SW1", "Gi1/0/1", "SW2", "Gi1/0/1"], ["SW1", "Gi1/0/2", "SW2", "Gi1/0/2"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.vlans.set(20, "DEV");
      },
      checks: [
        ["Gi1/0/1・Gi1/0/2 が channel-group 1 で LACP", (st) => ["Gi1/0/1", "Gi1/0/2"].every((k) => st.ifs[k].group === 1 && isProto(st.ifs[k].gmode) === "LACP")],
        ["2本とも束に入っている（P）", (st) => ["Gi1/0/1", "Gi1/0/2"].every((k) => memberFlag(st, k) === "P")],
        ["Port-channel1 が switchport mode trunk", (st) => !!st.ifs.Po1 && st.ifs.Po1.mode === "trunk"],
        ["Port-channel1 の許可 VLAN が 10,20 だけ", (st) => !!st.ifs.Po1 && has(st.ifs.Po1.allowed, [10, 20])],
        ["show etherchannel summary で Po1(SU)", (st) => !!st.ifs.Po1 && linkUp(st, "Po1")],
      ],
      hint:
        "<p>2本まとめて選ぶには <code>interface range g1/0/1 - 2</code>。<br>相手が <strong>passive</strong> なので、こちらが <strong>passive だと束ならない</strong>（どちらも誘わない）。<br>束ねたあとの設定は <code>interface port-channel 1</code> に入れると、メンバーにも反映される。</p>",
      answer: [
        { dev: "SW1", note: "束ねてトランクにする", lines: [
          "enable",
          "configure terminal",
          "interface range Gi1/0/1 - 2   ! 2本まとめて選ぶ（省略形でよい）",
          " channel-group 1 mode active   ! 相手が passive なので、こちらは active",
          "interface Port-channel1   ! 以後の設定は Port-channel 側へ",
          " switchport mode trunk   ! トランクに固定",
          " switchport trunk allowed vlan 10,20   ! 運ぶ VLAN を決める",
          " end",
          "show etherchannel summary   ! Po1(SU) と (P) を確かめる",
        ] },
        { dev: "SW2", note: "タブで SW2 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show etherchannel summary   ! SW2 側も Po1(SU)、メンバーは (P)",
        ] },
      ],
    },

    stp: {
      title: "ルートブリッジを決める",
      figure: "<svg viewBox=\"0 0 640 240\" role=\"img\" aria-label=\"SW1・SW2・SW3の三角形の構成。SW1のGi1/0/23がSW2、Gi1/0/24がSW3につながる。いまはSW2がルート\"><path class=\"ln\" d=\"M200 57 H440\"/><path class=\"ln\" d=\"M200 86 L250 150\"/><path class=\"ln\" d=\"M440 86 L390 150\"/><text class=\"s\" x=\"115\" y=\"18\" text-anchor=\"middle\">優先度 VLAN 10：32768／VLAN 20：24576</text><rect class=\"box\" x=\"30\" y=\"28\" width=\"170\" height=\"58\" rx=\"10\"/><text class=\"t\" x=\"115\" y=\"52\" text-anchor=\"middle\">SW2</text><text class=\"s\" x=\"115\" y=\"72\" text-anchor=\"middle\">MAC 00a1.0000.0100</text><rect class=\"tag\" x=\"30\" y=\"94\" width=\"170\" height=\"22\" rx=\"5\"/><text class=\"s\" x=\"115\" y=\"109\" text-anchor=\"middle\">いまのルート（VLAN 10・20）</text><text class=\"s\" x=\"525\" y=\"18\" text-anchor=\"middle\">優先度 32768</text><rect class=\"box\" x=\"440\" y=\"28\" width=\"170\" height=\"58\" rx=\"10\"/><text class=\"t\" x=\"525\" y=\"52\" text-anchor=\"middle\">SW3</text><text class=\"s\" x=\"525\" y=\"72\" text-anchor=\"middle\">MAC 00a1.0000.0200</text><rect class=\"sw\" x=\"235\" y=\"150\" width=\"170\" height=\"58\" rx=\"10\"/><text class=\"t\" x=\"320\" y=\"174\" text-anchor=\"middle\">SW1</text><text class=\"s\" x=\"320\" y=\"194\" text-anchor=\"middle\">MAC 00a1.0000.0300</text><text class=\"s\" x=\"236\" y=\"134\" text-anchor=\"end\">Gi1/0/23</text><text class=\"s\" x=\"404\" y=\"134\">Gi1/0/24</text><text class=\"s\" x=\"320\" y=\"230\" text-anchor=\"middle\">優先度 32768（ここを設定する）</text></svg>",
      lead: "3台が三角形につながっている。SW1 を VLAN 10 のルートブリッジにする。",
      facts: [["つなぎ","SW1 の Gi1/0/23 → SW2、Gi1/0/24 → SW3"],["VLAN 10","3台とも優先度 32768。MAC がいちばん小さい SW2 がルート"],["VLAN 20","SW2 に root primary を設定済み（優先度 24576）。SW2 がルート"]],
      goals: [
        "STP を Rapid PVST+ にする",
        "VLAN 10 では SW1 をルートブリッジにする",
        "VLAN 20 では SW1 を予備のルート（root secondary）にする",
      ],
      mac: "00a1.0000.0300",
      devices: {
        SW2: { mac: "00a1.0000.0100", setup(st) { swInit(st, { 10: "SALES", 20: "DEV" }, ["Gi1/0/23", "Gi1/0/24"]); st.stp.prio[20] = 24576; } },
        SW3: { mac: "00a1.0000.0200", setup(st) { swInit(st, { 10: "SALES", 20: "DEV" }, ["Gi1/0/23", "Gi1/0/24"]); } },
      },
      conns: [["SW1", "Gi1/0/23", "SW2", "Gi1/0/23"], ["SW1", "Gi1/0/24", "SW3", "Gi1/0/23"], ["SW2", "Gi1/0/24", "SW3", "Gi1/0/24"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.vlans.set(20, "DEV");
        st.ifs["Gi1/0/23"].mode = "trunk";
        st.ifs["Gi1/0/24"].mode = "trunk";
      },
      checks: [
        ["spanning-tree mode rapid-pvst", (st) => st.stp.mode === "rapid-pvst"],
        ["VLAN 10 で SW1 がルートブリッジ", (st) => { const s = stpVlan(st, 10); return !!s && s.isRoot; }],
        ["VLAN 20 の優先度が 28672（secondary）", (st) => st.stp.prio[20] === 28672],
        ["VLAN 20 のルートは SW2 のまま", (st) => { const s = stpVlan(st, 20); return !!s && s.root.name === "SW2"; }],
      ],
      hint:
        "<p><code>spanning-tree vlan 10 root primary</code> と <code>spanning-tree vlan 20 root secondary</code> を使う。<br>設定したあとに <code>show running-config</code> を見ると、<strong>root primary が priority の数字に置き換わって</strong>保存されているのが分かる。<br><code>show spanning-tree vlan 20</code> では、Gi1/0/24 の役割が変わっているかも見てみよう。</p>",
      answer: [
        { dev: "SW1", note: "STP のモードと優先度", lines: [
          "enable",
          "configure terminal",
          "spanning-tree mode rapid-pvst   ! Rapid PVST+ に",
          "spanning-tree vlan 10 root primary   ! 優先度 24576 になり、ルートになる",
          "spanning-tree vlan 20 root secondary   ! 優先度 28672（予備のルート）",
          "end",
          "show spanning-tree vlan 10   ! This bridge is the root を確かめる",
        ] },
        { dev: "SW2", note: "タブで SW2 に切り替えて確かめる", lines: [
          "enable",
          "show spanning-tree vlan 20   ! VLAN 20 のルートは SW2 のまま（This bridge is the root）",
          "show spanning-tree vlan 10   ! VLAN 10 のルートは SW1（Gi1/0/23 が Root）",
        ] },
      ],
    },

    "stp-build": {
      title: "STP を一から組む（VLAN ごとの負荷分散）",
      figure: '<svg viewBox="0 0 640 250" role="img" aria-label="ディストリビューションのSW1とSW2、アクセスのSW3。VLAN10はSW1、VLAN20はSW2をルートにする"><path class="ln" d="M215 52 H425"/><path class="ln" d="M150 81 L275 150"/><path class="ln" d="M490 81 L365 150"/><path class="ln" d="M320 208 V222"/><rect class="sw" x="45" y="23" width="170" height="58" rx="10"/><text class="t" x="130" y="47" text-anchor="middle">SW1</text><text class="s" x="130" y="67" text-anchor="middle">MAC 00a1.0000.0300</text><rect class="sw" x="425" y="23" width="170" height="58" rx="10"/><text class="t" x="510" y="47" text-anchor="middle">SW2</text><text class="s" x="510" y="67" text-anchor="middle">MAC 00a1.0000.0100</text><rect class="sw" x="235" y="150" width="170" height="58" rx="10"/><text class="t" x="320" y="174" text-anchor="middle">SW3（アクセス）</text><text class="s" x="320" y="194" text-anchor="middle">MAC 00a1.0000.0200</text><rect class="pc" x="270" y="222" width="100" height="24" rx="6"/><text class="s" x="320" y="238" text-anchor="middle">PC（VLAN 10）</text><text class="s" x="320" y="44" text-anchor="middle">Gi1/0/23 同士</text><text class="s" x="196" y="128" text-anchor="end">SW3 Gi1/0/1</text><text class="s" x="444" y="128">SW3 Gi1/0/2</text><text class="s" x="383" y="236">Gi1/0/10</text><rect class="tag" x="45" y="1" width="170" height="19" rx="5"/><text class="s" x="130" y="15" text-anchor="middle">VLAN 10 のルートにする</text><rect class="tag" x="425" y="1" width="170" height="19" rx="5"/><text class="s" x="510" y="15" text-anchor="middle">VLAN 20 のルートにする</text></svg>',
      lead: "3台の STP を組む。VLAN 10 は SW1、VLAN 20 は SW2 をルートにして、SW3 の上りの2本のリンクを VLAN ごとに使い分ける。",
      facts: [["つなぎ", "SW1 と SW2 は Gi1/0/23 同士。SW3 の Gi1/0/1 → SW1、Gi1/0/2 → SW2"], ["SW3 Gi1/0/10", "PC がつながっている（VLAN 10 にする）"], ["準備", "VLAN 10・20 と、スイッチ間のトランクは3台とも設定済み。STP は既定のまま（PVST+、優先度 32768）"]],
      goals: [
        "3台とも STP を Rapid PVST+ にする",
        "VLAN 10 は SW1 をルート、SW2 を予備のルートにする",
        "VLAN 20 は SW2 をルート、SW1 を予備のルートにする",
        "SW3 の Gi1/0/10 を VLAN 10 のアクセスポートにし、PortFast と BPDU ガードを入れる",
        "SW3 で、VLAN ごとにブロックされるポートが違うことを確かめる",
      ],
      mac: "00a1.0000.0300",
      devices: {
        SW2: { mac: "00a1.0000.0100", setup(st) { st.vlans.set(10, "SALES"); st.vlans.set(20, "DEV"); ["Gi1/0/23", "Gi1/0/24"].forEach((k) => (st.ifs[k].mode = "trunk")); } },
        SW3: {
          mac: "00a1.0000.0200",
          links: { "Gi1/0/10": { hosts: ["192.168.10.11"] } },
          setup(st) { st.vlans.set(10, "SALES"); st.vlans.set(20, "DEV"); ["Gi1/0/1", "Gi1/0/2"].forEach((k) => (st.ifs[k].mode = "trunk")); },
        },
      },
      conns: [["SW1", "Gi1/0/23", "SW2", "Gi1/0/23"], ["SW1", "Gi1/0/24", "SW3", "Gi1/0/1"], ["SW2", "Gi1/0/24", "SW3", "Gi1/0/2"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.vlans.set(20, "DEV");
        ["Gi1/0/23", "Gi1/0/24"].forEach((k) => (st.ifs[k].mode = "trunk"));
      },
      checks: [
        ["3台とも Rapid PVST+", (st) => ["SW1", "SW2", "SW3"].every((n) => st.world.devs[n].stp.mode === "rapid-pvst")],
        ["VLAN 10 のルートが SW1", (st) => { const x = stpVlan(st, 10); return !!x && x.isRoot; }],
        ["VLAN 10 の予備のルートが SW2（SW1 より大きく、既定の 32768 より小さい）", (st) => { const a = myPrio(st, 10), b = myPrio(st.world.devs.SW2, 10); return b > a && b < 32768; }],
        ["VLAN 20 のルートが SW2", (st) => { const x = stpVlan(st.world.devs.SW2, 20); return !!x && x.isRoot; }],
        ["VLAN 20 の予備のルートが SW1（SW2 より大きく、既定の 32768 より小さい）", (st) => { const a = myPrio(st.world.devs.SW2, 20), b = myPrio(st, 20); return b > a && b < 32768; }],
        ["SW3 の Gi1/0/10 が VLAN 10 のアクセスポートで、PortFast と BPDU ガードが有効", (st) => { const s3 = st.world.devs.SW3, c = s3.ifs["Gi1/0/10"]; return c.mode === "access" && c.access === 10 && portfastOn(s3, "Gi1/0/10") && bpduguardOn(s3, "Gi1/0/10"); }],
        ["SW3 で、VLAN 10 は Gi1/0/2、VLAN 20 は Gi1/0/1 がブロックされている", (st) => {
          const s3 = st.world.devs.SW3, alt = (v) => { const x = stpVlan(s3, v); return x ? x.ports.filter((p) => p.role === "Altn").map((p) => p.k).join(",") : ""; };
          return alt(10) === "Gi1/0/2" && alt(20) === "Gi1/0/1";
        }],
      ],
      hint:
        "<p>端末の上のタブで SW1・SW2・SW3 を切り替えて、それぞれ設定する。<br>ルートは <code>spanning-tree vlan 10 root primary</code>、予備は <code>spanning-tree vlan 20 root secondary</code>（優先度は 24576 と 28672 になる）。<br>SW3 で <code>show spanning-tree vlan 10</code> と <code>vlan 20</code> を見比べると、ルートポート（Root）とブロックしているポート（Altn）が入れ替わっている。これで、上りの2本を VLAN ごとに使い分けられる。</p>",
      answer: [
        { dev: "SW1", note: "VLAN 10 のルート、VLAN 20 の予備", lines: [
          "enable",
          "configure terminal",
          "spanning-tree mode rapid-pvst   ! Rapid PVST+ にする",
          "spanning-tree vlan 10 root primary   ! VLAN 10 のルート（優先度 24576）",
          "spanning-tree vlan 20 root secondary   ! VLAN 20 の予備（優先度 28672）",
          "end",
        ] },
        { dev: "SW2", note: "タブで SW2 に切り替える。VLAN 20 のルート、VLAN 10 の予備", lines: [
          "enable",
          "configure terminal",
          "spanning-tree mode rapid-pvst",
          "spanning-tree vlan 20 root primary   ! VLAN 20 のルート",
          "spanning-tree vlan 10 root secondary   ! VLAN 10 の予備",
          "end",
        ] },
        { dev: "SW3", note: "タブで SW3 に切り替える。PC のポートと確かめ", lines: [
          "enable",
          "configure terminal",
          "spanning-tree mode rapid-pvst",
          "interface Gi1/0/10",
          " switchport mode access   ! PC 用のアクセスポート",
          " switchport access vlan 10",
          " spanning-tree portfast   ! すぐ転送を始める",
          " spanning-tree bpduguard enable   ! スイッチをつながれたら止める",
          " end",
          "show spanning-tree vlan 10   ! Gi1/0/1（SW1 へ）が Root、Gi1/0/2 が Altn",
          "show spanning-tree vlan 20   ! Gi1/0/2（SW2 へ）が Root、Gi1/0/1 が Altn",
        ] },
      ],
    },

    "stp-cost": {
      title: "ルートポートをコストで変える",
      figure: '<svg viewBox="0 0 640 240" role="img" aria-label="SW1・SW2・SW3の三角形。どのリンクもコスト4。SW2がルート"><path class="ln" d="M200 57 H440"/><path class="ln" d="M200 86 L250 150"/><path class="ln" d="M440 86 L390 150"/><text class="s" x="320" y="50" text-anchor="middle">コスト 4</text><text class="s" x="196" y="122" text-anchor="end">コスト 4</text><text class="s" x="444" y="122">コスト 4</text><rect class="tag" x="30" y="4" width="170" height="20" rx="5"/><text class="s" x="115" y="18" text-anchor="middle">ルート（VLAN 10・20）</text><rect class="box" x="30" y="28" width="170" height="58" rx="10"/><text class="t" x="115" y="52" text-anchor="middle">SW2</text><text class="s" x="115" y="72" text-anchor="middle">MAC 00a1.0000.0100</text><rect class="box" x="440" y="28" width="170" height="58" rx="10"/><text class="t" x="525" y="52" text-anchor="middle">SW3</text><text class="s" x="525" y="72" text-anchor="middle">MAC 00a1.0000.0200</text><rect class="sw" x="235" y="150" width="170" height="58" rx="10"/><text class="t" x="320" y="174" text-anchor="middle">SW1</text><text class="s" x="320" y="194" text-anchor="middle">MAC 00a1.0000.0300</text><text class="s" x="236" y="146" text-anchor="end">Gi1/0/23</text><text class="s" x="404" y="146">Gi1/0/24</text><text class="s" x="320" y="230" text-anchor="middle">ここを設定する</text></svg>',
      lead: "VLAN 10 だけ、SW1 のルートポートを SW3 経由（Gi1/0/24）に変える。ルートブリッジは SW2 のまま。",
      facts: [["つなぎ", "SW1 の Gi1/0/23 → SW2、Gi1/0/24 → SW3。SW2 と SW3 もつながっている"], ["ルート", "VLAN 10・20 とも SW2（優先度は3台とも 32768、MAC がいちばん小さい）"], ["コスト", "どのリンクも 4（GigabitEthernet の既定）"], ["STP", "Rapid PVST+（設定済み）"]],
      goals: [
        "show spanning-tree vlan 10 で、いまのルートポートとルートまでのコストを確かめる",
        "VLAN 10 だけ、ルートポートを Gi1/0/24 にする（Gi1/0/23 のコストを上げる）",
        "VLAN 20 のルートポートは Gi1/0/23 のまま",
        "ルートブリッジ（優先度）は変えない",
      ],
      mac: "00a1.0000.0300",
      devices: {
        SW2: { mac: "00a1.0000.0100", setup(st) { swInit(st, { 10: "SALES", 20: "DEV" }, ["Gi1/0/23", "Gi1/0/24"]); } },
        SW3: { mac: "00a1.0000.0200", setup(st) { swInit(st, { 10: "SALES", 20: "DEV" }, ["Gi1/0/23", "Gi1/0/24"]); } },
      },
      conns: [["SW1", "Gi1/0/23", "SW2", "Gi1/0/23"], ["SW1", "Gi1/0/24", "SW3", "Gi1/0/23"], ["SW2", "Gi1/0/24", "SW3", "Gi1/0/24"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.vlans.set(20, "DEV");
        st.ifs["Gi1/0/23"].mode = "trunk";
        st.ifs["Gi1/0/24"].mode = "trunk";
        st.stp.mode = "rapid-pvst";
      },
      checks: [
        ["VLAN 10 のルートポートが Gi1/0/24", (st) => { const x = stpVlan(st, 10); return !!x && !!x.rootPort && x.rootPort.k === "Gi1/0/24"; }],
        ["VLAN 20 のルートポートは Gi1/0/23 のまま", (st) => { const x = stpVlan(st, 20); return !!x && !!x.rootPort && x.rootPort.k === "Gi1/0/23"; }],
        ["ルートブリッジは SW2 のまま（優先度を変えていない）", (st) => [10, 20].every((v) => { const x = stpVlan(st, v); return !!x && x.root.name === "SW2"; }) && st.stp.prio[10] == null && st.stp.prio[20] == null],
      ],
      hint:
        "<p>ルートポートは「ルートまでのコストの合計」がいちばん小さいポート。いまは Gi1/0/23 が 4、Gi1/0/24 が 4＋4＝8。<br>Gi1/0/23 で <code>spanning-tree vlan 10 cost 20</code> のように VLAN を指定すると、その VLAN だけコストが変わる（<code>spanning-tree cost</code> だと全部の VLAN が変わる）。<br><code>port-priority</code> を変えても、自分のルートポートは変わらない（隣のスイッチの選び方に効く）。</p>",
      answer: [
        { dev: "SW1", lines: [
          "enable",
          "show spanning-tree vlan 10   ! Root の Cost 4、Port 23",
          "configure terminal",
          "interface Gi1/0/23",
          " spanning-tree vlan 10 cost 20   ! VLAN 10 だけコストを 20 に（4＋4＝8 より大きく）",
          " end",
          "show spanning-tree vlan 10   ! Cost 8、Port 24。Gi1/0/23 は Altn",
          "show spanning-tree vlan 20   ! VLAN 20 は Gi1/0/23 のまま",
        ] },
      ],
    },

    bpduguard: {
      title: "PortFast と BPDU ガード",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="SW1のGi1/0/1にPC、Gi1/0/2に勝手につながれたスイッチ"><path class="ln" d="M220 70 L400 40 M220 100 L400 128"/><rect class="sw" x="50" y="56" width="170" height="58" rx="10"/><text class="t" x="135" y="90" text-anchor="middle">SW1</text><rect class="pc" x="400" y="20" width="150" height="40" rx="8"/><text class="t" x="475" y="45" text-anchor="middle">PC</text><rect class="box" x="400" y="108" width="150" height="40" rx="10"/><text class="t" x="475" y="133" text-anchor="middle">スイッチ</text><text class="s" x="228" y="56">Gi1/0/1</text><text class="s" x="228" y="126">Gi1/0/2</text><rect class="tag" x="380" y="152" width="190" height="16" rx="4"/><text class="s" x="475" y="164" text-anchor="middle">勝手につながれた（BPDU を出す）</text></svg>',
      lead: "PC 用のポートで、PC がすぐ通信できるようにし、スイッチがつながれたら止まるようにする。",
      facts: [["Gi1/0/1", "PC がつながっている"], ["Gi1/0/2", "PC 用のはずが、誰かが小さなスイッチをつないでいる"], ["VLAN", "VLAN 10 は作成済み"]],
      goals: [
        "Gi1/0/1・Gi1/0/2 をアクセスポート（VLAN 10）にする",
        "2つのポートで PortFast と BPDU ガードを有効にする",
        "Gi1/0/2 が err-disabled になったことを確かめる（show interfaces status）",
        "Gi1/0/1 は connected のまま",
      ],
      links: {
        "Gi1/0/1": { hosts: ["192.168.10.11"] },
        "Gi1/0/2": { peer: "SW9", peerIf: "Gi0/1", mode: "dynamic auto" },
      },
      bridges: { SW9: { mac: "00a1.0000.0900" } },
      setup(st) {
        st.vlans.set(10, "SALES");
      },
      checks: [
        ["2つのポートがアクセスポート（VLAN 10）", (st) => ["Gi1/0/1", "Gi1/0/2"].every((k) => st.ifs[k].mode === "access" && st.ifs[k].access === 10)],
        ["2つのポートで PortFast が有効", (st) => ["Gi1/0/1", "Gi1/0/2"].every((k) => portfastOn(st, k))],
        ["2つのポートで BPDU ガードが有効", (st) => ["Gi1/0/1", "Gi1/0/2"].every((k) => bpduguardOn(st, k))],
        ["Gi1/0/2 が err-disabled", (st) => st.ifs["Gi1/0/2"].errdis === "bpduguard"],
        ["Gi1/0/1 は connected", (st) => linkUp(st, "Gi1/0/1")],
      ],
      hint:
        "<p>まとめて設定するなら <code>interface range g1/0/1 - 2</code>。<br><code>switchport mode access</code>・<code>switchport access vlan 10</code>・<code>spanning-tree portfast</code>・<code>spanning-tree bpduguard enable</code> を入れる。<br>グローバルで <code>spanning-tree portfast default</code> と <code>spanning-tree portfast bpduguard default</code> を使ってもよい（アクセスポートすべてに効く）。<br>err-disabled から戻すには、原因（スイッチ）を外してから <code>shutdown</code> → <code>no shutdown</code>。</p>",
      answer: [
        { dev: "SW1", lines: [
          "enable",
          "configure terminal",
          "interface range Gi1/0/1 - 2   ! PC 用のポートをまとめて選ぶ",
          " switchport mode access   ! アクセスポートに固定",
          " switchport access vlan 10",
          " spanning-tree portfast   ! すぐ転送を始める",
          " spanning-tree bpduguard enable   ! BPDU を受けたら err-disabled にする",
          " end",
          "show interfaces status   ! Gi1/0/2 が err-disabled",
          "show interfaces status err-disabled   ! 原因が bpduguard",
        ] },
      ],
    },

    rootguard: {
      title: "ルートガード",
      figure: '<svg viewBox="0 0 640 230" role="img" aria-label="ディストリビューションのSW1とSW2、下流のアクセススイッチSW3。SW3が優先度0でルートを奪っている"><path class="ln" d="M215 52 H425"/><path class="ln" d="M150 81 L275 150"/><path class="ln" d="M490 81 L365 150"/><rect class="sw" x="45" y="23" width="170" height="58" rx="10"/><text class="t" x="130" y="47" text-anchor="middle">SW1</text><text class="s" x="130" y="67" text-anchor="middle">優先度 24576（本来のルート）</text><rect class="box" x="425" y="23" width="170" height="58" rx="10"/><text class="t" x="510" y="47" text-anchor="middle">SW2</text><text class="s" x="510" y="67" text-anchor="middle">優先度 28672</text><rect class="box" x="235" y="150" width="170" height="58" rx="10"/><text class="t" x="320" y="174" text-anchor="middle">SW3（アクセス）</text><text class="s" x="320" y="194" text-anchor="middle">MAC 00a1.0000.0500</text><rect class="tag" x="235" y="212" width="170" height="16" rx="4"/><text class="s" x="320" y="224" text-anchor="middle">優先度 0 に設定されてしまった</text><text class="s" x="320" y="44" text-anchor="middle">Gi1/0/23</text><text class="s" x="196" y="128" text-anchor="end">Gi1/0/24</text><text class="s" x="130" y="16" text-anchor="middle">ここを設定する</text><text class="s" x="510" y="16" text-anchor="middle">ここも設定する</text><text class="s" x="444" y="128">Gi1/0/24</text><text class="s" x="320" y="104" text-anchor="middle">ディストリビューション（上）とアクセス（下）</text></svg>',
      lead: "下流のアクセススイッチ SW3 が優先度 0 に設定され、VLAN 10 のルートを奪っている。SW1 と SW2 の下流へのポートにルートガードを入れて、ルートを取り戻す。",
      facts: [["SW1", "ディストリビューション。VLAN 10 の優先度 24576（本来のルート）"], ["Gi1/0/23", "→ SW2（もう1台のディストリビューション。優先度 28672）"], ["Gi1/0/24", "→ SW3（アクセススイッチ。優先度 0 に設定されてしまった）"], ["SW2", "Gi1/0/23 → SW1、Gi1/0/24 → SW3（SW3 は SW2 にもつながっている）"], ["STP", "Rapid PVST+（設定済み）"]],
      goals: [
        "show spanning-tree vlan 10 で、いまのルートを確かめる",
        "SW1 の下流（SW3）へのポートにルートガードを入れる",
        "SW2 の下流（SW3）へのポートにもルートガードを入れる（タブで SW2 に切り替える）",
        "SW1 が VLAN 10 のルートに戻り、下流へのポートが ROOT_Inc で止まったことを確かめる",
      ],
      mac: "00a1.0000.0300",
      devices: {
        SW2: { mac: "00a1.0000.0100", setup(st) { swInit(st, { 10: "SALES" }, ["Gi1/0/23", "Gi1/0/24"]); st.stp.prio[10] = 28672; } },
        SW3: { mac: "00a1.0000.0500", setup(st) { swInit(st, { 10: "SALES" }, ["Gi1/0/1", "Gi1/0/2"]); st.stp.prio[10] = 0; } },
      },
      conns: [["SW1", "Gi1/0/23", "SW2", "Gi1/0/23"], ["SW1", "Gi1/0/24", "SW3", "Gi1/0/1"], ["SW2", "Gi1/0/24", "SW3", "Gi1/0/2"]],
      setup(st) {
        st.vlans.set(10, "SALES");
        st.ifs["Gi1/0/23"].mode = "trunk";
        st.ifs["Gi1/0/24"].mode = "trunk";
        st.stp.mode = "rapid-pvst";
        st.stp.prio[10] = 24576;
      },
      checks: [
        ["SW1 の Gi1/0/24 にルートガード", (st) => st.ifs["Gi1/0/24"].guard === "root"],
        ["SW2 の Gi1/0/24（SW3 へ）にルートガード", (st) => st.world.devs.SW2.ifs["Gi1/0/24"].guard === "root"],
        ["ディストリビューション同士のリンク（Gi1/0/23）には入れていない", (st) => st.ifs["Gi1/0/23"].guard !== "root" && st.world.devs.SW2.ifs["Gi1/0/23"].guard !== "root"],
        ["SW1 が VLAN 10 のルート", (st) => { const x = stpVlan(st, 10); return !!x && x.isRoot; }],
        ["SW1 の Gi1/0/24 が ROOT_Inc で止まっている", (st) => { const x = stpVlan(st, 10); return !!x && x.ports.some((p) => p.k === "Gi1/0/24" && p.inc); }],
      ],
      hint:
        "<p>ルートガードは、<strong>その先にルートが来てはいけない</strong>ポート（下流へのポート）に入れる：<code>spanning-tree guard root</code>。<br>SW1 だけに入れても、SW3 の強い BPDU は <strong>SW2 を経由して</strong> SW1 の Gi1/0/23 に届いてしまう。<strong>下流へのポートは全部</strong>（SW2 の Gi1/0/24 も）守る。<br>ディストリビューション同士のリンク（Gi1/0/23）に入れると、本来のルートの情報まで受け付けなくなる。<br>止まったポートは、強い BPDU が来なくなれば自動で戻る（err-disabled にはならない）。</p>",
      answer: [
        { dev: "SW1", note: "下流へのポートを守る", lines: [
          "enable",
          "show spanning-tree vlan 10   ! Root が SW3（優先度 0）、Gi1/0/24 が Root",
          "configure terminal",
          "interface Gi1/0/24",
          " spanning-tree guard root   ! 下流からのルートを受け付けない",
          " end",
          "show spanning-tree vlan 10   ! まだ SW2 経由で SW3 がルート（Gi1/0/23 が Root）",
        ] },
        { dev: "SW2", note: "タブで SW2 に切り替える", lines: [
          "enable",
          "configure terminal",
          "interface Gi1/0/24",
          " spanning-tree guard root   ! SW2 の下流（SW3 へ）も守る",
          " end",
        ] },
        { dev: "SW1", note: "タブで SW1 に戻って確かめる", lines: [
          "show spanning-tree vlan 10   ! This bridge is the root、Gi1/0/24 は BKN* ROOT_Inc",
          "show spanning-tree inconsistentports   ! Root Inconsistent",
        ] },
      ],
    },

    // ---------------------------------------------------------------- L3（ルータ）
    ospf: {
      title: "OSPF で隣接を作る",
      figure: "<svg viewBox=\"0 0 640 160\" role=\"img\" aria-label=\"LAN、R1、R2が並ぶ構成。すべてエリア0\"><rect class=\"po\" x=\"8\" y=\"10\" width=\"624\" height=\"140\" rx=\"12\"/><text class=\"s\" x=\"20\" y=\"28\">エリア 0</text><path class=\"ln\" d=\"M120 75 H235 M405 75 H480\"/><rect class=\"pc\" x=\"30\" y=\"52\" width=\"90\" height=\"46\" rx=\"8\"/><text class=\"t\" x=\"75\" y=\"80\" text-anchor=\"middle\">LAN（PC）</text><rect class=\"sw\" x=\"235\" y=\"46\" width=\"170\" height=\"58\" rx=\"18\"/><text class=\"t\" x=\"320\" y=\"72\" text-anchor=\"middle\">R1</text><text class=\"s\" x=\"320\" y=\"90\" text-anchor=\"middle\">Lo0 1.1.1.1/32</text><rect class=\"box\" x=\"480\" y=\"46\" width=\"140\" height=\"58\" rx=\"18\"/><text class=\"t\" x=\"550\" y=\"72\" text-anchor=\"middle\">R2</text><text class=\"s\" x=\"550\" y=\"90\" text-anchor=\"middle\">RID 2.2.2.2</text><text class=\"s\" x=\"178\" y=\"66\" text-anchor=\"middle\">192.168.1.0/24</text><text class=\"s\" x=\"229\" y=\"92\" text-anchor=\"end\">Gi0/1 .1</text><text class=\"s\" x=\"442\" y=\"66\" text-anchor=\"middle\">10.0.12.0/30</text><text class=\"s\" x=\"411\" y=\"92\">Gi0/0 .1</text><text class=\"s\" x=\"474\" y=\"92\" text-anchor=\"end\">.2</text><text class=\"s\" x=\"320\" y=\"126\" text-anchor=\"middle\">ここを設定する</text><text class=\"s\" x=\"550\" y=\"126\" text-anchor=\"middle\">192.168.2.0/24 も持つ</text></svg>",
      device: "router",
      lead: "R1 で OSPF を動かし、R2 と隣接を作る。IP アドレスは設定済み。",
      facts: [["Gi0/0","10.0.12.1/30 → R2"],["Gi0/1","192.168.1.1/24 → PC のいる LAN"],["Lo0","1.1.1.1/32"],["R2","エリア 0 で OSPF を動かしている。ルータ ID 2.2.2.2"]],
      goals: [
        "OSPF のプロセス 1 を作り、ルータ ID を 1.1.1.1 にする",
        "Gi0/0・Gi0/1・Lo0 をエリア 0 に入れる",
        "LAN 側の Gi0/1 には hello を送らないようにする（passive-interface）",
        "R2 と隣接ができ（FULL）、2.2.2.2 と 192.168.2.0/24 への経路が載ったことを確かめる",
      ],
      links: { "Gi0/1": { lan: true, hosts: ["192.168.1.10"] } },
      devices: {
        R2: {
          links: { "Gi0/1": { lan: true, hosts: ["192.168.2.10"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.12.2", "255.255.255.252");
            setIp(st, "Gi0/1", "192.168.2.1", "255.255.255.0");
            setIp(st, "Lo0", "2.2.2.2", "255.255.255.255");
            ospfInit(st, "2.2.2.2", ["Gi0/1"]);
          },
        },
      },
      conns: [["R1", "Gi0/0", "R2", "Gi0/0"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.12.1", "255.255.255.252");
        setIp(st, "Gi0/1", "192.168.1.1", "255.255.255.0");
        setIp(st, "Lo0", "1.1.1.1", "255.255.255.255");
      },
      checks: [
        ["ルータ ID が 1.1.1.1", (st) => !!st.ospf && st.ospf.rid === "1.1.1.1"],
        ["Gi0/0・Gi0/1・Lo0 がエリア 0", (st) => ["Gi0/0", "Gi0/1", "Lo0"].every((k) => { const a = ospfArea(st, k); return a && areaNum(a.area) === 0; })],
        ["Gi0/1 が passive-interface（Gi0/0 は違う）", (st) => !!st.ospf && isPassive(st, "Gi0/1") && !isPassive(st, "Gi0/0")],
        ["R2（2.2.2.2）と FULL", (st) => ospfAdj(st).some((n) => n.p.rid === "2.2.2.2" && n.full)],
        ["2.2.2.2/32 と 192.168.2.0/24 が O で載っている", (st) => ["2.2.2.2/32", "192.168.2.0/24"].every((x) => rib(st).some((r) => r.code === "O" && r.net + "/" + r.len === x))],
      ],
      hint:
        "<p>プロセスは <code>router ospf 1</code> で作る。<br>インタフェースをエリアに入れるには、<code>network 10.0.12.0 0.0.0.3 area 0</code> のように<strong>ワイルドカードマスク</strong>で書くか、インタフェースで <code>ip ospf 1 area 0</code> と書く。<br>R2 とつながる Gi0/0 を passive にすると、隣接ができなくなる。</p>",
      answer: [
        { dev: "R1", note: "OSPF を設定する", lines: [
          "enable",
          "configure terminal",
          "router ospf 1   ! プロセス 1 を作る（番号はこのルータの中だけの意味）",
          " router-id 1.1.1.1   ! ルータ ID を決める",
          " network 10.0.12.0 0.0.0.3 area 0   ! Gi0/0 をエリア 0 へ",
          " network 192.168.1.0 0.0.0.255 area 0   ! Gi0/1 をエリア 0 へ",
          " network 1.1.1.1 0.0.0.0 area 0   ! Lo0 をエリア 0 へ",
          " passive-interface Gi0/1   ! LAN には hello を送らない",
          " end",
          "show ip ospf neighbor   ! 2.2.2.2 が FULL になったか",
          "show ip route ospf   ! O の経路が載ったか",
        ] },
        { dev: "R2", note: "タブで R2 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show ip ospf neighbor   ! 1.1.1.1 が FULL/BDR",
          "show ip route ospf   ! R1 の LAN（192.168.1.0/24）と 1.1.1.1 が載った",
        ] },
      ],
    },

    "ospf-cost": {
      title: "コストで経路を選ばせる",
      figure: "<svg viewBox=\"0 0 640 220\" role=\"img\" aria-label=\"R1からR2経由とR3経由の2つの道で、R4の先の10.4.4.0/24へ行ける構成\"><path class=\"ln\" d=\"M140 90 L230 40 M140 112 L230 168 M350 40 L410 92 M350 168 L410 112 M520 101 H550\"/><rect class=\"sw\" x=\"20\" y=\"76\" width=\"120\" height=\"50\" rx=\"18\"/><text class=\"t\" x=\"80\" y=\"106\" text-anchor=\"middle\">R1</text><rect class=\"box\" x=\"230\" y=\"16\" width=\"120\" height=\"46\" rx=\"18\"/><text class=\"t\" x=\"290\" y=\"44\" text-anchor=\"middle\">R2</text><rect class=\"box\" x=\"230\" y=\"146\" width=\"120\" height=\"46\" rx=\"18\"/><text class=\"t\" x=\"290\" y=\"174\" text-anchor=\"middle\">R3</text><rect class=\"box\" x=\"410\" y=\"78\" width=\"110\" height=\"46\" rx=\"18\"/><text class=\"t\" x=\"465\" y=\"106\" text-anchor=\"middle\">R4</text><rect class=\"pc\" x=\"550\" y=\"80\" width=\"84\" height=\"42\" rx=\"8\"/><text class=\"s\" x=\"592\" y=\"98\" text-anchor=\"middle\">LAN</text><text class=\"s\" x=\"592\" y=\"113\" text-anchor=\"middle\">10.4.4.0/24</text><text class=\"s\" x=\"172\" y=\"56\" text-anchor=\"end\">Gi0/0</text><text class=\"s\" x=\"172\" y=\"152\" text-anchor=\"end\">Gi0/1</text><text class=\"s\" x=\"320\" y=\"212\" text-anchor=\"middle\">どのリンクもコスト 1。R1 から 10.4.4.0/24 へは、R2 経由と R3 経由の2通りの道がある</text></svg>",
      device: "router",
      lead: "R1 から R4 の LAN へは2通りの道がある。R2 経由だけを使うようにする。",
      facts: [["Gi0/0","10.0.12.1/30 → R2"],["Gi0/1","10.0.13.1/30 → R3"],["宛先","R4 の LAN 10.4.4.0/24（R2・R3 のどちらの先にもある）"],["OSPF","設定済み。どのリンクもコスト 1"]],
      goals: [
        "show ip route で、10.4.4.0/24 への経路が2本（等コスト）あることを確かめる",
        "R3 経由は予備にしたい。Gi0/1 のコストを上げて、R2 経由の1本だけが使われるようにする",
        "R3 との隣接は切らない",
      ],
      devices: {
        R2: { setup(st) { setIp(st, "Gi0/0", "10.0.12.2", "255.255.255.252"); setIp(st, "Gi0/1", "10.0.24.1", "255.255.255.252"); setIp(st, "Lo0", "2.2.2.2", "255.255.255.255"); ospfInit(st, "2.2.2.2"); } },
        R3: { setup(st) { setIp(st, "Gi0/0", "10.0.13.2", "255.255.255.252"); setIp(st, "Gi0/1", "10.0.34.1", "255.255.255.252"); setIp(st, "Lo0", "3.3.3.3", "255.255.255.255"); ospfInit(st, "3.3.3.3"); } },
        R4: {
          links: { "Gi0/2": { lan: true, hosts: ["10.4.4.10"] } },
          setup(st) { setIp(st, "Gi0/0", "10.0.24.2", "255.255.255.252"); setIp(st, "Gi0/1", "10.0.34.2", "255.255.255.252"); setIp(st, "Gi0/2", "10.4.4.1", "255.255.255.0"); setIp(st, "Lo0", "4.4.4.4", "255.255.255.255"); ospfInit(st, "4.4.4.4", ["Gi0/2"]); },
        },
      },
      conns: [["R1", "Gi0/0", "R2", "Gi0/0"], ["R1", "Gi0/1", "R3", "Gi0/0"], ["R2", "Gi0/1", "R4", "Gi0/0"], ["R3", "Gi0/1", "R4", "Gi0/1"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.12.1", "255.255.255.252");
        setIp(st, "Gi0/1", "10.0.13.1", "255.255.255.252");
        setIp(st, "Lo0", "1.1.1.1", "255.255.255.255");
        st.ospf = newOspf(st, 1);
        st.ospf.cfgRid = st.ospf.rid = "1.1.1.1";
        st.ospf.networks.push({ addr: "0.0.0.0", wild: "255.255.255.255", area: "0" });
      },
      checks: [
        ["Gi0/1 のコストが Gi0/0 より大きい", (st) => !!st.ospf && ospfCost(st, "Gi0/1") > ospfCost(st, "Gi0/0")],
        ["10.4.4.0/24 が R2（10.0.12.2）経由の1本だけ", (st) => { const r = rib(st).find((x) => x.net === "10.4.4.0" && x.len === 24); return !!r && r.via.length === 1 && r.via[0].ip === "10.0.12.2"; }],
        ["R3（3.3.3.3）とは FULL のまま", (st) => ospfAdj(st).some((n) => n.p.rid === "3.3.3.3" && n.full)],
      ],
      hint:
        "<p>経路の数字 <code>[110/3]</code> の 3 がメトリック（コストの合計）。<br>インタフェースで <code>ip ospf cost 100</code> のようにコストを直接決められる。<br>コストは<strong>出ていく側のインタフェース</strong>の値が足されるので、R1 の Gi0/1 で変える。<br><code>shutdown</code> や <code>passive-interface</code> で R3 を切るのは、予備にならないので不正解。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "show ip route ospf   ! 10.4.4.0/24 が via 2本（[110/3]）",
          "configure terminal",
          "interface Gi0/1",
          " ip ospf cost 100   ! R3 側のコストを上げる",
          " end",
          "show ip route ospf   ! via 10.0.12.2 の1本になった",
          "show ip ospf interface brief   ! Gi0/1 の Cost が 100",
        ] },
      ],
    },

    "ospf-fix": {
      title: "隣接ができない原因を探す",
      figure: "<svg viewBox=\"0 0 640 160\" role=\"img\" aria-label=\"R1のGi0/0とR3のGi0/0がつながっているが、隣接できない\"><path class=\"ln\" d=\"M230 75 H410\"/><rect class=\"sw\" x=\"60\" y=\"46\" width=\"170\" height=\"58\" rx=\"18\"/><text class=\"t\" x=\"145\" y=\"72\" text-anchor=\"middle\">R1</text><text class=\"s\" x=\"145\" y=\"90\" text-anchor=\"middle\">RID 1.1.1.1</text><rect class=\"box\" x=\"410\" y=\"46\" width=\"170\" height=\"58\" rx=\"18\"/><text class=\"t\" x=\"495\" y=\"72\" text-anchor=\"middle\">R3</text><text class=\"s\" x=\"495\" y=\"90\" text-anchor=\"middle\">RID 3.3.3.3</text><text class=\"s\" x=\"320\" y=\"66\" text-anchor=\"middle\">10.0.13.0/30</text><text class=\"s\" x=\"238\" y=\"94\">Gi0/0 .1</text><text class=\"s\" x=\"402\" y=\"94\" text-anchor=\"end\">.2 Gi0/0</text><rect class=\"tag\" x=\"270\" y=\"112\" width=\"100\" height=\"22\" rx=\"5\"/><text class=\"s\" x=\"320\" y=\"127\" text-anchor=\"middle\">隣接できない</text><text class=\"s\" x=\"145\" y=\"128\" text-anchor=\"middle\">ここを直す</text><text class=\"s\" x=\"495\" y=\"128\" text-anchor=\"middle\">エリア 0・hello 10 秒・dead 40 秒</text><text class=\"s\" x=\"495\" y=\"146\" text-anchor=\"middle\">（設定は正しい）</text></svg>",
      device: "router",
      lead: "R1 と R3 の間で隣接ができない（show ip ospf neighbor に何も出ない）。R1 側の原因を見つけて直す。",
      facts: [["R1 Gi0/0","10.0.13.1/30 → R3"],["R3 Gi0/0","10.0.13.2/30・エリア 0・hello 10 秒・dead 40 秒（正しい）"],["R3","ルータ ID 3.3.3.3"]],
      goals: [
        "原因を2つ見つける",
        "直して、R3 と FULL になる",
        "3.3.3.3/32 への経路が載ったことを確かめる",
      ],
      devices: {
        R3: {
          links: { "Gi0/1": { lan: true, hosts: ["192.168.3.10"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.13.2", "255.255.255.252");
            setIp(st, "Gi0/1", "192.168.3.1", "255.255.255.0");
            setIp(st, "Lo0", "3.3.3.3", "255.255.255.255");
            ospfInit(st, "3.3.3.3", ["Gi0/1"]);
          },
        },
      },
      conns: [["R1", "Gi0/0", "R3", "Gi0/0"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.13.1", "255.255.255.252");
        setIp(st, "Lo0", "1.1.1.1", "255.255.255.255");
        st.ifs["Gi0/0"].hello = 5;
        st.ospf = newOspf(st, 1);
        st.ospf.cfgRid = st.ospf.rid = "1.1.1.1";
        st.ospf.networks.push({ addr: "1.1.1.1", wild: "0.0.0.0", area: "0" }, { addr: "10.0.13.0", wild: "0.0.0.3", area: "1" });
      },
      checks: [
        ["Gi0/0 がエリア 0", (st) => { const a = ospfArea(st, "Gi0/0"); return !!a && areaNum(a.area) === 0; }],
        ["Gi0/0 の hello 10 秒・dead 40 秒", (st) => helloOf(st.ifs["Gi0/0"]) === 10 && deadOf(st.ifs["Gi0/0"]) === 40],
        ["R3（3.3.3.3）と FULL", (st) => ospfAdj(st).some((n) => n.p.rid === "3.3.3.3" && n.full)],
        ["3.3.3.3/32 が載っている", (st) => rib(st).some((r) => r.code === "O" && r.net === "3.3.3.3")],
      ],
      hint:
        "<p><code>show ip ospf interface Gi0/0</code> で、<strong>エリア</strong>と <strong>Hello・Dead の秒数</strong>を R3 と比べる。<br>コマンドを打つと出てくる <code>%OSPF-4-ERRRCV</code> のログも手がかりになる。<br>network を直すときは、<code>no network …</code> で古い行を消してから入れ直す。<code>no ip ospf hello-interval</code> で hello を既定に戻すと、dead も 40 秒に戻る。</p>",
      answer: [
        { dev: "R1", note: "原因を見つけて直す", lines: [
          "enable",
          "show ip ospf interface Gi0/0   ! Area 1、Hello 5・Dead 20 になっている",
          "configure terminal",
          "router ospf 1",
          " no network 10.0.13.0 0.0.0.3 area 1   ! 間違ったエリアの行を消す",
          " network 10.0.13.0 0.0.0.3 area 0   ! エリア 0 で入れ直す",
          "interface Gi0/0",
          " no ip ospf hello-interval   ! hello を 10 秒に戻す（dead も 40 秒に戻る）",
          " end",
          "show ip ospf neighbor   ! 3.3.3.3 が FULL になったか",
        ] },
        { dev: "R3", note: "タブで R3 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show ip ospf neighbor   ! 1.1.1.1 が FULL/BDR",
        ] },
      ],
    },

    ebgp: {
      title: "eBGP で ISP とつなぐ",
      figure: "<svg viewBox=\"0 0 640 178\" role=\"img\" aria-label=\"AS65001のLANとR1、AS65002のISPのルータ。R1とISPの間がeBGP\"><rect class=\"po\" x=\"8\" y=\"12\" width=\"392\" height=\"120\" rx=\"12\"/><text class=\"s\" x=\"20\" y=\"30\">AS 65001（自社）</text><rect class=\"po\" x=\"448\" y=\"12\" width=\"184\" height=\"120\" rx=\"12\"/><text class=\"s\" x=\"460\" y=\"30\">AS 65002（ISP）</text><path class=\"ln\" d=\"M120 80 H205 M375 80 H470\"/><rect class=\"pc\" x=\"24\" y=\"56\" width=\"96\" height=\"48\" rx=\"8\"/><text class=\"t\" x=\"72\" y=\"78\" text-anchor=\"middle\">LAN</text><text class=\"s\" x=\"72\" y=\"95\" text-anchor=\"middle\">172.16.10.0/24</text><rect class=\"sw\" x=\"205\" y=\"50\" width=\"170\" height=\"60\" rx=\"18\"/><text class=\"t\" x=\"290\" y=\"76\" text-anchor=\"middle\">R1</text><text class=\"s\" x=\"290\" y=\"94\" text-anchor=\"middle\">Lo0 1.1.1.1/32</text><rect class=\"box\" x=\"470\" y=\"50\" width=\"146\" height=\"60\" rx=\"18\"/><text class=\"t\" x=\"543\" y=\"76\" text-anchor=\"middle\">ISP</text><text class=\"s\" x=\"543\" y=\"94\" text-anchor=\"middle\">203.0.113.2</text><text class=\"s\" x=\"197\" y=\"98\" text-anchor=\"end\">Gi0/1</text><text class=\"s\" x=\"424\" y=\"72\" text-anchor=\"middle\">eBGP</text><text class=\"s\" x=\"381\" y=\"98\">.1</text><text class=\"s\" x=\"463\" y=\"98\" text-anchor=\"end\">.2</text><text class=\"s\" x=\"290\" y=\"154\" text-anchor=\"middle\">ここを設定する（Gi0/0 は 203.0.113.1/30）</text><text class=\"s\" x=\"543\" y=\"154\" text-anchor=\"middle\">デフォルトルートと</text><text class=\"s\" x=\"543\" y=\"170\" text-anchor=\"middle\">198.51.100.0/24 を送ってくる</text></svg>",
      device: "router",
      lead: "R1（AS 65001）を、ISP と eBGP でつなぐ。IP アドレスは設定済み。",
      facts: [["Gi0/0","203.0.113.1/30 → ISP（203.0.113.2・AS 65002）"],["Gi0/1","172.16.10.1/24 → 社内の LAN"],["Lo0","1.1.1.1/32"],["ISP","設定済み。デフォルトルートと 198.51.100.0/24 を送ってくる"]],
      goals: [
        "BGP を AS 65001 で動かす",
        "203.0.113.2（AS 65002）と eBGP のネイバーになる",
        "社内の LAN 172.16.10.0/24 を ISP に広告する",
        "show ip bgp summary で接続できたこと、デフォルトルートが B で載ったことを確かめる",
      ],
      links: {
        "Gi0/0": { bgp: { ip: "203.0.113.2", as: 65002, expectAs: 65001, routes: [{ net: "0.0.0.0", len: 0 }, { net: "198.51.100.0", len: 24 }] } },
        "Gi0/1": { lan: true, hosts: ["172.16.10.10"] },
      },
      setup(st) {
        setIp(st, "Gi0/0", "203.0.113.1", "255.255.255.252");
        setIp(st, "Gi0/1", "172.16.10.1", "255.255.255.0");
        setIp(st, "Lo0", "1.1.1.1", "255.255.255.255");
      },
      checks: [
        ["203.0.113.2 と Established", (st) => bgpPeers(st).some((p) => p.ip === "203.0.113.2" && p.state === "Established")],
        ["172.16.10.0/24 を広告している（BGP の表にある）", (st) => !!st.bgp && bgpLocal(st).some((n) => n.net === "172.16.10.0" && n.len === 24)],
        ["デフォルトルートが B で載っている", (st) => rib(st).some((r) => r.code === "B" && r.len === 0)],
      ],
      hint:
        "<p>ネイバーは <code>neighbor 203.0.113.2 remote-as 65002</code>（相手のアドレスと<strong>相手の</strong> AS 番号）。<br>広告は <code>network 172.16.10.0 mask 255.255.255.0</code>。<strong>mask を省くと 172.16.0.0/16（クラス B の長さ）</strong>として扱われ、ルーティングテーブルに同じ経路がないので広告されない。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "router bgp 65001   ! 自分の AS 番号",
          " neighbor 203.0.113.2 remote-as 65002   ! 相手のアドレスと AS 番号",
          " network 172.16.10.0 mask 255.255.255.0   ! ルーティングテーブルと同じ長さで書く",
          " end",
          "show ip bgp summary   ! State/PfxRcd に受け取った経路の数が出れば接続できている",
          "show ip bgp   ! 自分の経路（Next Hop 0.0.0.0）と ISP の経路",
          "show ip route bgp   ! B* 0.0.0.0/0 が載ったか",
        ] },
      ],
    },



    eigrp: {
      title: "EIGRP でネイバーを作る",
      device: "router",
      figure: '<svg viewBox="0 0 640 222" role="img" aria-label="R1、R2、R3が三角形につながり、それぞれLANを持つ構成"><path class="ln" d="M120 110 H170 M280 100 L380 42 M280 120 L380 178 M435 64 V156 M490 42 H540 M490 178 H540"/><rect class="pc" x="20" y="88" width="100" height="44" rx="8"/><text class="t" x="70" y="108" text-anchor="middle">LAN</text><text class="s" x="70" y="124" text-anchor="middle">192.168.1.0/24</text><rect class="sw" x="170" y="86" width="110" height="48" rx="18"/><text class="t" x="225" y="115" text-anchor="middle">R1</text><rect class="box" x="380" y="20" width="110" height="44" rx="18"/><text class="t" x="435" y="47" text-anchor="middle">R2</text><rect class="box" x="380" y="156" width="110" height="44" rx="18"/><text class="t" x="435" y="183" text-anchor="middle">R3</text><rect class="pc" x="540" y="22" width="92" height="40" rx="8"/><text class="s" x="586" y="46" text-anchor="middle">192.168.2.0/24</text><rect class="pc" x="540" y="158" width="92" height="40" rx="8"/><text class="s" x="586" y="182" text-anchor="middle">192.168.3.0/24</text><text class="s" x="345" y="58" text-anchor="end">Gi0/0 10.0.12.0/30</text><text class="s" x="345" y="172" text-anchor="end">Gi0/1 10.0.13.0/30</text><text class="s" x="445" y="114">10.0.23.0/30</text><text class="s" x="145" y="80" text-anchor="middle">Gi0/2</text><text class="s" x="320" y="216" text-anchor="middle">R2・R3 は EIGRP（AS 100）を設定済み。どのリンクも GigabitEthernet</text></svg>',
      lead: "R1 で EIGRP を動かし、R2・R3 とネイバーになる。IP アドレスは設定済み。",
      facts: [["Gi0/0", "10.0.12.1/30 → R2"], ["Gi0/1", "10.0.13.1/30 → R3"], ["Gi0/2", "192.168.1.1/24 → PC のいる LAN"], ["R2・R3", "EIGRP の AS 100 で設定済み。R2 の LAN は 192.168.2.0/24、R3 の LAN は 192.168.3.0/24。R2 と R3 も 10.0.23.0/30 でつながっている"]],
      goals: [
        "EIGRP を AS 100 で動かす（R2・R3 と同じ AS 番号）",
        "Gi0/0・Gi0/1・Gi0/2 を network で EIGRP に入れる（10.0.12.0 0.0.0.3 のようにワイルドカードマスクで書く）",
        "LAN 側の Gi0/2 には hello を送らないようにする（passive-interface）",
        "R2・R3 とネイバーになり、192.168.2.0/24 と 192.168.3.0/24 が D の経路で載ったことを確かめる",
        "show ip eigrp topology で、192.168.3.0/24 のサクセサと FD を確かめる",
      ],
      links: { "Gi0/2": { lan: true, hosts: ["192.168.1.10"] } },
      devices: {
        R2: {
          links: { "Gi0/2": { lan: true, hosts: ["192.168.2.10"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.12.2", "255.255.255.252");
            setIp(st, "Gi0/1", "10.0.23.1", "255.255.255.252");
            setIp(st, "Gi0/2", "192.168.2.1", "255.255.255.0");
            eigrpInit(st, [["10.0.12.0", "0.0.0.3"], ["10.0.23.0", "0.0.0.3"], ["192.168.2.0", "0.0.0.255"]], ["Gi0/2"]);
          },
        },
        R3: {
          links: { "Gi0/2": { lan: true, hosts: ["192.168.3.10"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.13.2", "255.255.255.252");
            setIp(st, "Gi0/1", "10.0.23.2", "255.255.255.252");
            setIp(st, "Gi0/2", "192.168.3.1", "255.255.255.0");
            eigrpInit(st, [["10.0.13.0", "0.0.0.3"], ["10.0.23.0", "0.0.0.3"], ["192.168.3.0", "0.0.0.255"]], ["Gi0/2"]);
          },
        },
      },
      conns: [["R1", "Gi0/0", "R2", "Gi0/0"], ["R1", "Gi0/1", "R3", "Gi0/0"], ["R2", "Gi0/1", "R3", "Gi0/1"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.12.1", "255.255.255.252");
        setIp(st, "Gi0/1", "10.0.13.1", "255.255.255.252");
        setIp(st, "Gi0/2", "192.168.1.1", "255.255.255.0");
      },
      checks: [
        ["EIGRP の AS が 100", (st) => !!st.eigrp && st.eigrp.asn === 100],
        ["Gi0/0・Gi0/1・Gi0/2 が EIGRP に入っている", (st) => ["Gi0/0", "Gi0/1", "Gi0/2"].every((k) => eigrpOn(st, k))],
        ["Gi0/2 が passive-interface（Gi0/0・Gi0/1 は違う）", (st) => !!st.eigrp && eigrpPassive(st, "Gi0/2") && !eigrpPassive(st, "Gi0/0") && !eigrpPassive(st, "Gi0/1")],
        ["R2（10.0.12.2）・R3（10.0.13.2）とネイバー", (st) => ["10.0.12.2", "10.0.13.2"].every((ip) => eigrpNbrs(st).some((n) => n.up && n.p.ip === ip))],
        ["192.168.2.0/24 と 192.168.3.0/24 が D で載っている", (st) => ["192.168.2.0/24", "192.168.3.0/24"].every((x) => rib(st).some((r) => r.code === "D" && r.net + "/" + r.len === x))],
      ],
      hint:
        "<p>EIGRP は <code>router eigrp 100</code> で動かす。この番号は <strong>AS 番号</strong>で、隣と<strong>同じでないとネイバーにならない</strong>（OSPF のプロセス ID とは違う）。<br>インタフェースは <code>network 10.0.12.0 0.0.0.3</code> のようにワイルドカードマスクで入れる。<code>network 10.0.0.0</code> のようにクラスフルで書くと、10.x.x.x のインタフェースがまとめて入る。<br>トポロジテーブルの <code>(3072/2816)</code> は <strong>(FD/RD)</strong>。R2 経由の経路は、RD（R2 から宛先までの距離）がサクセサの FD より小さくないので、FS にならない。<code>show ip eigrp topology all-links</code> で見える。</p>",
      answer: [
        { dev: "R1", note: "EIGRP を設定する", lines: [
          "enable",
          "configure terminal",
          "router eigrp 100   ! AS 番号（R2・R3 と同じ）",
          " network 10.0.12.0 0.0.0.3   ! Gi0/0 を EIGRP へ",
          " network 10.0.13.0 0.0.0.3   ! Gi0/1 を EIGRP へ",
          " network 192.168.1.0 0.0.0.255   ! Gi0/2（LAN）を EIGRP へ",
          " passive-interface Gi0/2   ! LAN には hello を送らない（経路は流す）",
          " end",
          "show ip eigrp neighbors   ! 10.0.12.2 と 10.0.13.2 がいる",
          "show ip route eigrp   ! D の経路（AD 90）",
          "show ip eigrp topology   ! 192.168.3.0/24 のサクセサは R3 経由、FD は 3072",
          "show ip eigrp topology all-links   ! R2 経由は (3328/3072)。RD 3072 が FD 3072 より小さくないので FS ではない",
        ] },
        { dev: "R3", note: "タブで R3 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show ip eigrp neighbors   ! R1（10.0.13.1）が増えた",
          "show ip route eigrp   ! R1 の LAN（192.168.1.0/24）が載った",
        ] },
      ],
    },

    // ---------------------------------------------------------------- IP サービス
    hsrp: {
      title: "HSRP でゲートウェイを冗長化する",
      device: "router",
      figure: '<svg viewBox="0 0 640 210" role="img" aria-label="R1とR2がLANのスイッチにつながり、PCは仮想IPをゲートウェイにする"><path class="ln" d="M165 76 L290 108 M475 76 L350 108 M300 140 L235 166 M340 140 L405 166"/><rect class="sw" x="80" y="20" width="170" height="56" rx="18"/><text class="t" x="165" y="44" text-anchor="middle">R1</text><text class="s" x="165" y="62" text-anchor="middle">Gi0/1 192.168.1.2</text><rect class="box" x="390" y="20" width="170" height="56" rx="18"/><text class="t" x="475" y="44" text-anchor="middle">R2</text><text class="s" x="475" y="62" text-anchor="middle">192.168.1.3（いまは Active）</text><rect class="tag" x="255" y="36" width="130" height="24" rx="5"/><text class="s" x="320" y="52" text-anchor="middle">仮想 IP 192.168.1.1</text><rect class="pc" x="260" y="108" width="120" height="32" rx="8"/><text class="s" x="320" y="129" text-anchor="middle">LAN（スイッチ）</text><rect class="pc" x="170" y="166" width="130" height="30" rx="8"/><text class="s" x="235" y="186" text-anchor="middle">PC（GW 192.168.1.1）</text><rect class="pc" x="340" y="166" width="130" height="30" rx="8"/><text class="s" x="405" y="186" text-anchor="middle">PC（GW 192.168.1.1）</text></svg>',
      lead: "PC のデフォルトゲートウェイ 192.168.1.1 を、R1 と R2 の HSRP で冗長化する。いまは R2 だけが Active。",
      facts: [["R1 Gi0/1", "192.168.1.2/24 → PC の LAN"], ["R2", "192.168.1.3。HSRP グループ 1、仮想 IP 192.168.1.1、優先度 100、preempt なし。いまは Active"], ["PC", "デフォルトゲートウェイは 192.168.1.1（仮想 IP）"]],
      goals: [
        "R1 の Gi0/1 で、HSRP グループ 1 の仮想 IP を 192.168.1.1 にする",
        "R1 の優先度を 110 にする",
        "R1 が Active になるようにする（R2 から役割を奪う）",
        "show standby brief で確かめる",
      ],
      links: {
        "Gi0/0": { hosts: ["10.0.0.2"] },
        "Gi0/1": { hosts: ["192.168.1.10", "192.168.1.11"] },
      },
      devices: {
        R2: {
          links: { "Gi0/0": { hosts: ["10.0.0.6"] }, "Gi0/1": { hosts: ["192.168.1.10", "192.168.1.11"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.0.5", "255.255.255.252");
            setIp(st, "Gi0/1", "192.168.1.3", "255.255.255.0");
            st.ifs["Gi0/1"].standby[1] = { ip: "192.168.1.1" };
          },
        },
      },
      conns: [["R1", "Gi0/1", "R2", "Gi0/1"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.0.1", "255.255.255.252");
        setIp(st, "Gi0/1", "192.168.1.2", "255.255.255.0");
      },
      checks: [
        ["グループ 1 の仮想 IP が 192.168.1.1", (st) => hsrpGroups(st).some((h) => h.k === "Gi0/1" && h.g === 1 && h.vip === "192.168.1.1" && h.cfg.ip === "192.168.1.1")],
        ["R1 の優先度が 110", (st) => hsrpGroups(st).some((h) => h.k === "Gi0/1" && h.g === 1 && h.prio === 110)],
        ["preempt が入っている", (st) => hsrpGroups(st).some((h) => h.k === "Gi0/1" && h.g === 1 && h.cfg.preempt)],
        ["R1 が Active", (st) => hsrpGroups(st).some((h) => h.k === "Gi0/1" && h.g === 1 && h.state === "Active")],
      ],
      hint:
        "<p>HSRP はインタフェースで <code>standby 1 ip 192.168.1.1</code>。<br>優先度は <code>standby 1 priority 110</code>。<br>優先度を上げただけでは Active は代わらない。<strong>preempt</strong>（<code>standby 1 preempt</code>）がないと、いまの Active から役割を奪わない。</p>",
      answer: [
        { dev: "R1", note: "HSRP を設定する", lines: [
          "enable",
          "configure terminal",
          "interface Gi0/1",
          " standby 1 ip 192.168.1.1   ! グループ 1 の仮想 IP（R2 と同じ）",
          " standby 1 priority 110   ! R2（100）より大きくする",
          " standby 1 preempt   ! 優先度が高ければ Active を奪う",
          " end",
          "show standby brief   ! State が Active、Standby が 192.168.1.3",
        ] },
        { dev: "R2", note: "タブで R2 に切り替えて、相手側でも確かめる", lines: [
          "enable",
          "show standby brief   ! R2 は Standby に回り、Active は 192.168.1.2（R1）",
        ] },
      ],
    },

    "hsrp-track": {
      title: "トラッキングで上流の障害に備える",
      device: "router",
      figure: '<svg viewBox="0 0 640 232" role="img" aria-label="R1とR2がそれぞれ上流につながり、LAN側でHSRPを組む構成"><path class="ln" d="M165 70 L290 42 M475 70 L350 42 M165 126 L290 150 M475 126 L350 150 M320 180 V196"/><rect class="pc" x="255" y="10" width="130" height="32" rx="8"/><text class="s" x="320" y="31" text-anchor="middle">上流（WAN）</text><rect class="sw" x="80" y="70" width="170" height="56" rx="18"/><text class="t" x="165" y="94" text-anchor="middle">R1（いまは Active）</text><text class="s" x="165" y="112" text-anchor="middle">優先度 110・preempt</text><rect class="box" x="390" y="70" width="170" height="56" rx="18"/><text class="t" x="475" y="94" text-anchor="middle">R2</text><text class="s" x="475" y="112" text-anchor="middle">優先度 100・preempt なし</text><rect class="tag" x="262" y="86" width="116" height="24" rx="5"/><text class="s" x="320" y="102" text-anchor="middle">仮想 IP 192.168.1.1</text><text class="s" x="214" y="50" text-anchor="end">Gi0/0</text><text class="s" x="214" y="150" text-anchor="end">Gi0/1</text><rect class="pc" x="260" y="150" width="120" height="30" rx="8"/><text class="s" x="320" y="170" text-anchor="middle">LAN（スイッチ）</text><rect class="pc" x="240" y="196" width="160" height="28" rx="8"/><text class="s" x="320" y="215" text-anchor="middle">PC（GW 192.168.1.1）</text></svg>',
      lead: "いまは R1 が Active。R1 の上流（Gi0/0）が切れたら、R2 に Active を譲るようにする。",
      facts: [["R1 Gi0/0", "10.0.0.1/30 → 上流"], ["R1 Gi0/1", "192.168.1.2/24。HSRP グループ 1（仮想 IP 192.168.1.1、優先度 110、preempt）。いまは Active"], ["R2 Gi0/1", "192.168.1.3/24。HSRP グループ 1、優先度 100、preempt なし"]],
      goals: [
        "R1 で、Gi0/0 の line-protocol を見張るトラッキング 1 を作る",
        "R1 の HSRP グループ 1 が track 1 を見て、Gi0/0 が切れたら優先度を 20 下げる（110 → 90）ようにする",
        "R1 の優先度が下がったら、R2 が Active を奪えるようにする",
        "R1 の Gi0/0 を shutdown して R2 が Active になるのを確かめ、no shutdown で R1 に戻す",
      ],
      links: { "Gi0/0": { hosts: ["10.0.0.2"] }, "Gi0/1": { hosts: ["192.168.1.10", "192.168.1.11"] } },
      devices: {
        R2: {
          links: { "Gi0/0": { hosts: ["10.0.0.6"] }, "Gi0/1": { hosts: ["192.168.1.10", "192.168.1.11"] } },
          setup(st) {
            setIp(st, "Gi0/0", "10.0.0.5", "255.255.255.252");
            setIp(st, "Gi0/1", "192.168.1.3", "255.255.255.0");
            st.ifs["Gi0/1"].standby[1] = { ip: "192.168.1.1" };
          },
        },
      },
      conns: [["R1", "Gi0/1", "R2", "Gi0/1"]],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.0.1", "255.255.255.252");
        setIp(st, "Gi0/1", "192.168.1.2", "255.255.255.0");
        st.ifs["Gi0/1"].standby[1] = { ip: "192.168.1.1", prio: 110, preempt: true };
      },
      checks: [
        ["track 1 が Gi0/0 の line-protocol を見張っている", (st) => !!st.tracks[1] && st.tracks[1].ifk === "Gi0/0"],
        ["グループ 1 が track 1 を見て、Gi0/0 が切れると優先度が R2 より小さくなる", (st) => {
          const s = st.ifs["Gi0/1"].standby[1], r2 = st.world.devs.R2.ifs["Gi0/1"].standby[1];
          if (!s || !s.track || s.track[1] == null || !r2) return false;
          return (s.prio != null ? s.prio : 100) - s.track[1] < (r2.prio != null ? r2.prio : 100);
        }],
        ["R2 に preempt が入っている", (st) => { const r2 = st.world.devs.R2.ifs["Gi0/1"].standby[1]; return !!r2 && !!r2.preempt; }],
        ["Gi0/0 を止めて、R2 が Active に代わったのを確かめた", (st) => Object.keys(st.world.hsrpHist).some((k) => k.startsWith("R1|Gi0/1|R2|Gi0/1|") && st.world.hsrpHist[k].has("R2"))],
        ["いまは Gi0/0 が戻り、R1 が Active", (st) => linkUp(st, "Gi0/0") && hsrpGroups(st).some((h) => h.k === "Gi0/1" && h.g === 1 && h.state === "Active")],
      ],
      hint:
        "<p>見張る対象は <code>track 1 interface GigabitEthernet0/0 line-protocol</code> で作る。<br>HSRP にはインタフェースで <code>standby 1 track 1 decrement 20</code>。<br>R1 の優先度が 90 に下がっても、<strong>R2 に preempt がないと R2 は Active を奪わない</strong>。R2 のタブで <code>standby 1 preempt</code> を入れる。<br>上流が切れたつもりで、R1 の Gi0/0 を <code>shutdown</code> してみる。</p>",
      answer: [
        { dev: "R1", note: "上流を見張り、切れたら優先度を下げる", lines: [
          "enable",
          "configure terminal",
          "track 1 interface Gi0/0 line-protocol   ! 上流のインタフェースを見張る",
          " exit",
          "interface Gi0/1",
          " standby 1 track 1 decrement 20   ! 切れたら 110 → 90",
          " end",
          "show track   ! Line protocol is Up、Tracked by: HSRP",
        ] },
        { dev: "R2", note: "タブで R2 に切り替えて、役割を奪えるようにする", lines: [
          "enable",
          "configure terminal",
          "interface Gi0/1",
          " standby 1 preempt   ! 相手より優先度が高くなったら Active を奪う",
          " end",
        ] },
        { dev: "R1", note: "R1 に戻って、上流が切れたつもりで試す", lines: [
          "configure terminal",
          "interface Gi0/0",
          " shutdown   ! 上流が切れたつもり",
          " do show standby brief   ! 優先度 90 で Standby、Active は 192.168.1.3（R2）",
          " no shutdown   ! 上流が戻った",
          " end",
          "show standby brief   ! 優先度 110 に戻り、preempt で R1 が Active",
        ] },
      ],
    },

    nat: {
      title: "NAT・PAT でインターネットに出る",
      device: "router",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="社内LAN、R1、ISP、Webサーバが並ぶ。R1のGi0/0が内側、Gi0/1が外側"><path class="ln" d="M160 70 H245 M375 70 H440 M510 70 H536"/><rect class="pc" x="10" y="42" width="150" height="56" rx="8"/><text class="t" x="85" y="66" text-anchor="middle">社内 LAN</text><text class="s" x="85" y="84" text-anchor="middle">PC .10〜.12・サーバ .20</text><rect class="sw" x="245" y="42" width="130" height="56" rx="18"/><text class="t" x="310" y="75" text-anchor="middle">R1</text><rect class="box" x="440" y="46" width="70" height="48" rx="18"/><text class="t" x="475" y="75" text-anchor="middle">ISP</text><rect class="pc" x="536" y="42" width="98" height="56" rx="8"/><text class="t" x="585" y="66" text-anchor="middle">Web</text><text class="s" x="585" y="84" text-anchor="middle">198.51.100.10</text><text class="s" x="237" y="62" text-anchor="end">Gi0/0</text><text class="s" x="237" y="92" text-anchor="end">inside</text><text class="s" x="383" y="62">Gi0/1</text><text class="s" x="383" y="92">outside</text><text class="s" x="320" y="140" text-anchor="middle">内側の 192.168.1.x を、外に出るときに 203.0.113.x に変換する</text></svg>',
      lead: "社内の LAN からインターネットに出られるように、R1 で NAT を設定する。",
      facts: [["Gi0/0", "192.168.1.1/24 → 社内の LAN（PC 192.168.1.10〜12、サーバ 192.168.1.20）"], ["Gi0/1", "203.0.113.1/29 → ISP"], ["使えるアドレス", "203.0.113.1〜203.0.113.5（ISP から割り当て）"]],
      goals: [
        "Gi0/0 を内側、Gi0/1 を外側にする",
        "192.168.1.0/24 の PC は、Gi0/1 のアドレスを共有して外に出る（PAT）",
        "サーバ 192.168.1.20 は、いつも 203.0.113.2 に変換する（静的 NAT）",
        "show ip nat translations で確かめる",
      ],
      links: {
        "Gi0/0": { hosts: ["192.168.1.10", "192.168.1.11", "192.168.1.12", "192.168.1.20"] },
        "Gi0/1": { hosts: ["203.0.113.6"] },
      },
      natDest: "198.51.100.10",
      setup(st) {
        setIp(st, "Gi0/0", "192.168.1.1", "255.255.255.0");
        setIp(st, "Gi0/1", "203.0.113.1", "255.255.255.248");
      },
      checks: [
        ["Gi0/0 が inside、Gi0/1 が outside", (st) => st.ifs["Gi0/0"].nat === "inside" && st.ifs["Gi0/1"].nat === "outside"],
        ["PC 3台が 203.0.113.1 に変換される（PAT）", (st) => ["192.168.1.10", "192.168.1.11", "192.168.1.12"].every((h) => natTranslations(st).some((r) => r.host === h && r.ig.startsWith("203.0.113.1:")))],
        ["overload（PAT）で設定している", (st) => st.natDynamic.some((r) => r.iface === "Gi0/1" && r.overload)],
        ["サーバ 192.168.1.20 が 203.0.113.2 に固定（静的 NAT）", (st) => st.natStatic.some((r) => r.local === "192.168.1.20" && r.global === "203.0.113.2")],
      ],
      hint:
        "<p>内側・外側は、インタフェースで <code>ip nat inside</code>／<code>ip nat outside</code>。<br>PAT は、変換する相手をアクセスリストで選び（<code>access-list 1 permit 192.168.1.0 0.0.0.255</code>）、<code>ip nat inside source list 1 interface Gi0/1 overload</code>。<br>静的 NAT は <code>ip nat inside source static 192.168.1.20 203.0.113.2</code>。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "interface Gi0/0",
          " ip nat inside   ! LAN 側が内側",
          "interface Gi0/1",
          " ip nat outside   ! ISP 側が外側",
          " exit",
          "access-list 1 permit 192.168.1.0 0.0.0.255   ! 変換する相手（社内の LAN）",
          "ip nat inside source list 1 interface Gi0/1 overload   ! Gi0/1 のアドレスを共有（PAT）",
          "ip nat inside source static 192.168.1.20 203.0.113.2   ! サーバは 1 対 1 で固定",
          "end",
          "show ip nat translations   ! Inside local と Inside global の対応",
        ] },
      ],
    },

    ntp: {
      title: "NTP で時刻を合わせる",
      device: "router",
      figure: '<svg viewBox="0 0 640 160" role="img" aria-label="R1と2台のNTPサーバが同じLANにある"><path class="ln" d="M190 78 H300 M300 40 V118 M300 40 H430 M300 118 H430"/><rect class="sw" x="40" y="50" width="150" height="56" rx="18"/><text class="t" x="115" y="74" text-anchor="middle">R1</text><text class="s" x="115" y="92" text-anchor="middle">Gi0/0 10.0.0.1</text><rect class="box" x="430" y="14" width="200" height="52" rx="10"/><text class="t" x="530" y="36" text-anchor="middle">NTP サーバ 1</text><text class="s" x="530" y="54" text-anchor="middle">10.0.0.123（stratum 1・GPS）</text><rect class="box" x="430" y="92" width="200" height="52" rx="10"/><text class="t" x="530" y="114" text-anchor="middle">NTP サーバ 2</text><text class="s" x="530" y="132" text-anchor="middle">10.0.0.124（stratum 2）</text></svg>',
      lead: "R1 の時刻を、社内の NTP サーバに合わせる。",
      facts: [["Gi0/0", "10.0.0.1/24 → サーバの LAN"], ["NTP サーバ 1", "10.0.0.123（stratum 1。GPS で時刻を得ている）"], ["NTP サーバ 2", "10.0.0.124（stratum 2。サーバ 1 に合わせている）"]],
      goals: [
        "2台とも NTP サーバとして設定する",
        "show ntp associations で、どちらを基準に選んだかを確かめる",
        "show ntp status で、R1 の stratum を確かめる",
      ],
      links: { "Gi0/0": { hosts: ["10.0.0.123", "10.0.0.124"] } },
      ntpServers: { "10.0.0.123": { stratum: 1, ref: ".GPS." }, "10.0.0.124": { stratum: 2, ref: "10.0.0.123" } },
      setup(st) {
        setIp(st, "Gi0/0", "10.0.0.1", "255.255.255.0");
      },
      checks: [
        ["10.0.0.123 と 10.0.0.124 を設定している", (st) => st.ntp.includes("10.0.0.123") && st.ntp.includes("10.0.0.124")],
        ["10.0.0.123 に同期している（R1 は stratum 2）", (st) => { const b = ntpPeers(st).best; return !!b && b.ip === "10.0.0.123"; }],
      ],
      hint:
        "<p><code>ntp server 10.0.0.123</code> のように1台ずつ書く。<br>stratum は「基準の時計から何段目か」。小さい方が基準に選ばれ、R1 はその1段下になる。<br>本物の機器では、同期するまで数分かかる。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "ntp server 10.0.0.123   ! stratum 1 のサーバ",
          "ntp server 10.0.0.124   ! 予備のサーバ",
          "end",
          "show ntp associations   ! * が付いたのが基準（sys.peer）",
          "show ntp status   ! synchronized、stratum 2",
        ] },
      ],
    },



    qos: {
      title: "QoS で音声を優先する",
      device: "router",
      figure: '<svg viewBox="0 0 640 172" role="img" aria-label="音声、業務アプリ、そのほかの通信がR1を通ってWANへ出る構成"><path class="ln" d="M170 33 L250 74 M170 85 H250 M170 137 L250 96 M380 85 H470"/><rect class="pc" x="20" y="16" width="150" height="34" rx="8"/><text class="s" x="95" y="38" text-anchor="middle">IP 電話（DSCP EF）</text><rect class="pc" x="20" y="68" width="150" height="34" rx="8"/><text class="s" x="95" y="90" text-anchor="middle">業務アプリ（AF31）</text><rect class="pc" x="20" y="120" width="150" height="34" rx="8"/><text class="s" x="95" y="142" text-anchor="middle">そのほか（DSCP 0）</text><rect class="sw" x="250" y="58" width="130" height="54" rx="18"/><text class="t" x="315" y="82" text-anchor="middle">R1</text><text class="s" x="315" y="100" text-anchor="middle">Gi0/0 → WAN</text><rect class="pc" x="470" y="62" width="150" height="46" rx="8"/><text class="t" x="545" y="82" text-anchor="middle">WAN</text><text class="s" x="545" y="99" text-anchor="middle">契約は 10 Mbps</text><text class="s" x="320" y="166" text-anchor="middle">WAN 側（Gi0/0）の出口で、音声を先に送り、業務アプリの帯域を守る</text></svg>',
      lead: "WAN が混んでも音声が途切れず、業務アプリが止まらないように、WAN 側の出口に QoS を入れる。",
      facts: [["Gi0/0", "10.0.0.1/30 → WAN（bandwidth 10000。契約は 10 Mbps）"], ["Gi0/1", "192.168.1.1/24 → LAN"], ["マーキング", "IP 電話は DSCP EF、業務アプリは AF31 を付けて送ってくる（LAN のスイッチで設定済み）"]],
      goals: [
        "音声（DSCP EF）を拾うクラス VOICE と、業務アプリ（DSCP AF31）を拾うクラス BUSINESS を作る",
        "ポリシー WAN-OUT を作り、VOICE は priority で帯域の 20%、BUSINESS は bandwidth で 30% にする",
        "そのほか（class-default）は fair-queue にする",
        "WAN 側の Gi0/0 に output で付け、show policy-map interface Gi0/0 で確かめる",
      ],
      links: { "Gi0/0": { hosts: ["10.0.0.2"] }, "Gi0/1": { lan: true, hosts: ["192.168.1.10"] } },
      setup(st) {
        setIp(st, "Gi0/0", "10.0.0.1", "255.255.255.252");
        st.ifs["Gi0/0"].bw = 10000;
        setIp(st, "Gi0/1", "192.168.1.1", "255.255.255.0");
      },
      checks: [
        ["Gi0/0 に output でポリシーが付いている", (st) => !!st.ifs["Gi0/0"].spOut && !!st.pmaps[st.ifs["Gi0/0"].spOut]],
        ["EF（音声）は priority で 20%（2,000 kbps）", (st) => { const cl = outClass(st, 46); return !!cl && !!cl.prio && (cl.prio.pct === 20 || cl.prio.kbps === 2000); }],
        ["AF31（業務アプリ）は bandwidth で 30%（3,000 kbps）", (st) => { const cl = outClass(st, 26); return !!cl && cl.name !== "class-default" && !!cl.bw && (cl.bw.pct === 30 || cl.bw.kbps === 3000); }],
        ["そのほか（DSCP 0）は class-default で fair-queue", (st) => { const cl = outClass(st, 0); return !!cl && cl.name === "class-default" && !!cl.fq; }],
        ["LAN 側（Gi0/1）には付けていない", (st) => !st.ifs["Gi0/1"].spIn && !st.ifs["Gi0/1"].spOut],
      ],
      hint:
        "<p>QoS は <strong>MQC</strong> の3段で書く。<code>class-map</code>（どの通信か）→ <code>policy-map</code>（どう扱うか）→ <code>service-policy</code>（どこに付けるか）。<br>DSCP で分けるには、class-map の中で <code>match dscp ef</code>。<br>policy-map の中で <code>class VOICE</code> と打ち、<code>priority percent 20</code>（優先キュー。LLQ）。業務アプリは <code>bandwidth percent 30</code>（最低限の帯域の保証。CBWFQ）。<br>キューができるのは出ていく向きだけなので、<code>service-policy output</code>。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "class-map match-any VOICE   ! 音声のクラス",
          " match dscp ef",
          "class-map match-any BUSINESS   ! 業務アプリのクラス",
          " match dscp af31",
          "policy-map WAN-OUT",
          " class VOICE",
          "  priority percent 20   ! 優先キュー（LLQ）。20% までは先に送る",
          " class BUSINESS",
          "  bandwidth percent 30   ! 混んでいても 30% は保証する（CBWFQ）",
          " class class-default",
          "  fair-queue   ! そのほかはフローごとに公平に",
          "interface Gi0/0",
          " service-policy output WAN-OUT   ! WAN へ出ていく向きに付ける",
          " end",
          "show policy-map interface Gi0/0   ! Priority: 20% (2000 kbps)、bandwidth 30% (3000 kbps)",
        ] },
      ],
    },

    // ---------------------------------------------------------------- セキュリティ
    "acl-ext": {
      title: "拡張 ACL でサーバへの通信を絞る",
      device: "router",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="PCのLANとサーバのLANの間にR1"><path class="ln" d="M170 70 H245 M395 70 H470"/><rect class="pc" x="10" y="40" width="160" height="60" rx="8"/><text class="t" x="90" y="64" text-anchor="middle">PC の LAN</text><text class="s" x="90" y="84" text-anchor="middle">PC1 .10・PC2 .20</text><rect class="sw" x="245" y="42" width="150" height="56" rx="18"/><text class="t" x="320" y="75" text-anchor="middle">R1</text><rect class="pc" x="470" y="40" width="160" height="60" rx="8"/><text class="t" x="550" y="64" text-anchor="middle">サーバの LAN</text><text class="s" x="550" y="84" text-anchor="middle">サーバ .100・プリンタ .200</text><text class="s" x="237" y="62" text-anchor="end">Gi0/0</text><text class="s" x="403" y="62">Gi0/1</text><text class="s" x="207" y="92" text-anchor="middle">192.168.1.0/24</text><text class="s" x="433" y="92" text-anchor="middle">10.0.0.0/24</text><text class="s" x="320" y="140" text-anchor="middle">PC からサーバ（10.0.0.100）へは Web と ping だけ</text></svg>',
      lead: "PC の LAN からサーバへの通信を、Web と ping だけに絞る。サーバ以外への通信は止めない。",
      facts: [["Gi0/0", "192.168.1.1/24 → PC の LAN（PC1 192.168.1.10、PC2 192.168.1.20）"], ["Gi0/1", "10.0.0.1/24 → サーバの LAN（サーバ 10.0.0.100、プリンタ 10.0.0.200）"]],
      goals: [
        "サーバ 10.0.0.100 へは、Web（TCP 80）と ping だけを通す",
        "サーバへのほかの通信（Telnet、SSH など）は止める",
        "サーバ以外（プリンタ 10.0.0.200 など）への通信は止めない",
        "拡張 ACL は送信元に近いところ（Gi0/0 の in）に置く",
      ],
      links: { "Gi0/0": { hosts: ["192.168.1.10", "192.168.1.20"] }, "Gi0/1": { hosts: ["10.0.0.100", "10.0.0.200"] } },
      flows: [
        { name: "web", label: "PC1 → サーバの Web（TCP 80）", src: "192.168.1.10", dst: "10.0.0.100", proto: "tcp", dport: 80, from: "Gi0/0", to: "Gi0/1" },
        { name: "ping", label: "PC1 → サーバへの ping", src: "192.168.1.10", dst: "10.0.0.100", proto: "icmp", from: "Gi0/0", to: "Gi0/1" },
        { name: "telnet", label: "PC1 → サーバの Telnet（TCP 23）", src: "192.168.1.10", dst: "10.0.0.100", proto: "tcp", dport: 23, from: "Gi0/0", to: "Gi0/1" },
        { name: "ssh", label: "PC2 → サーバの SSH（TCP 22）", src: "192.168.1.20", dst: "10.0.0.100", proto: "tcp", dport: 22, from: "Gi0/0", to: "Gi0/1" },
        { name: "print", label: "PC2 → プリンタの印刷（TCP 631）", src: "192.168.1.20", dst: "10.0.0.200", proto: "tcp", dport: 631, from: "Gi0/0", to: "Gi0/1" },
      ],
      setup(st) {
        setIp(st, "Gi0/0", "192.168.1.1", "255.255.255.0");
        setIp(st, "Gi0/1", "10.0.0.1", "255.255.255.0");
      },
      checks: [
        ["サーバへの Web が通る", (st) => flowOk(st, "web")],
        ["サーバへの ping が通る", (st) => flowOk(st, "ping")],
        ["サーバへの Telnet は止まる", (st) => !flowOk(st, "telnet")],
        ["サーバへの SSH は止まる", (st) => !flowOk(st, "ssh")],
        ["プリンタへの通信は止まらない", (st) => flowOk(st, "print")],
        ["拡張 ACL を Gi0/0 の in に置いている", (st) => { const a = st.ifs["Gi0/0"].aclIn && findAcl(st, st.ifs["Gi0/0"].aclIn); return !!a && a.type === "extended"; }],
      ],
      hint:
        "<p>名前付きの拡張 ACL は <code>ip access-list extended 名前</code> で作り、1行ずつ <code>permit tcp 送信元 宛先 eq www</code> のように書く。<br>ACL は<strong>上から順に</strong>見て、最初に一致した行で決まる。<strong>最後には見えない deny any</strong> があるので、ほかを通すなら最後に <code>permit ip any any</code> が要る。<br>インタフェースには <code>ip access-group 名前 in</code> で付ける。「通信を試す」で途中の結果を見られる。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "ip access-list extended TO-SERVER   ! 名前付きの拡張 ACL",
          " permit tcp 192.168.1.0 0.0.0.255 host 10.0.0.100 eq www   ! サーバへの Web を許可",
          " permit icmp 192.168.1.0 0.0.0.255 host 10.0.0.100   ! サーバへの ping を許可",
          " deny ip any host 10.0.0.100   ! サーバへのほかの通信は止める",
          " permit ip any any   ! ほかの宛先は通す（これがないと全部止まる）",
          "interface Gi0/0",
          " ip access-group TO-SERVER in   ! 送信元（PC）に近いところで、入ってくるときに",
          " end",
          "show access-lists   ! 行ごとの matches",
        ] },
      ],
    },

    "acl-std": {
      title: "標準 ACL を置く場所",
      device: "router",
      figure: '<svg viewBox="0 0 640 200" role="img" aria-label="R1にPCのLAN、サーバのLAN、ISPがつながる"><path class="ln" d="M170 100 H245 M395 86 L470 46 M395 114 L470 154"/><rect class="pc" x="10" y="70" width="160" height="60" rx="8"/><text class="t" x="90" y="94" text-anchor="middle">PC の LAN</text><text class="s" x="90" y="114" text-anchor="middle">PC1 .10・PC2 .20</text><rect class="sw" x="245" y="72" width="150" height="56" rx="18"/><text class="t" x="320" y="105" text-anchor="middle">R1</text><rect class="pc" x="470" y="16" width="160" height="56" rx="8"/><text class="t" x="550" y="40" text-anchor="middle">サーバの LAN</text><text class="s" x="550" y="58" text-anchor="middle">10.0.0.0/24</text><rect class="box" x="470" y="128" width="160" height="56" rx="18"/><text class="t" x="550" y="152" text-anchor="middle">ISP</text><text class="s" x="550" y="170" text-anchor="middle">インターネット</text><text class="s" x="237" y="92" text-anchor="end">Gi0/0</text><text class="s" x="420" y="58" text-anchor="middle">Gi0/1</text><text class="s" x="420" y="150" text-anchor="middle">Gi0/2</text></svg>',
      lead: "PC2 だけ、サーバの LAN に入れないようにする。PC2 もインターネットには出られるようにしておく。",
      facts: [["Gi0/0", "192.168.1.1/24 → PC の LAN（PC1 192.168.1.10、PC2 192.168.1.20）"], ["Gi0/1", "10.0.0.1/24 → サーバの LAN（サーバ 10.0.0.100）"], ["Gi0/2", "203.0.113.1/30 → ISP（インターネット）"]],
      goals: [
        "PC2（192.168.1.20）からサーバの LAN への通信を、標準 ACL で止める",
        "PC1 はサーバの LAN に入れる",
        "PC2 も PC1 も、インターネットには出られる",
      ],
      links: { "Gi0/0": { hosts: ["192.168.1.10", "192.168.1.20"] }, "Gi0/1": { hosts: ["10.0.0.100"] }, "Gi0/2": { hosts: ["203.0.113.2"] } },
      flows: [
        { name: "pc2srv", label: "PC2 → サーバの Web", src: "192.168.1.20", dst: "10.0.0.100", proto: "tcp", dport: 80, from: "Gi0/0", to: "Gi0/1" },
        { name: "pc1srv", label: "PC1 → サーバの Web", src: "192.168.1.10", dst: "10.0.0.100", proto: "tcp", dport: 80, from: "Gi0/0", to: "Gi0/1" },
        { name: "pc2net", label: "PC2 → インターネットの Web サイト", src: "192.168.1.20", dst: "198.51.100.10", proto: "tcp", dport: 443, from: "Gi0/0", to: "Gi0/2" },
        { name: "pc1net", label: "PC1 → インターネットの Web サイト", src: "192.168.1.10", dst: "198.51.100.10", proto: "tcp", dport: 443, from: "Gi0/0", to: "Gi0/2" },
      ],
      setup(st) {
        setIp(st, "Gi0/0", "192.168.1.1", "255.255.255.0");
        setIp(st, "Gi0/1", "10.0.0.1", "255.255.255.0");
        setIp(st, "Gi0/2", "203.0.113.1", "255.255.255.252");
      },
      checks: [
        ["PC2 からサーバの LAN へは止まる", (st) => !flowOk(st, "pc2srv")],
        ["PC1 からサーバの LAN へは通る", (st) => flowOk(st, "pc1srv")],
        ["PC2 はインターネットに出られる", (st) => flowOk(st, "pc2net")],
        ["PC1 もインターネットに出られる", (st) => flowOk(st, "pc1net")],
        ["標準 ACL を使っている", (st) => ["Gi0/0", "Gi0/1", "Gi0/2"].some((k) => [st.ifs[k].aclIn, st.ifs[k].aclOut].some((n) => n && findAcl(st, n) && findAcl(st, n).type === "standard"))],
      ],
      hint:
        "<p>標準 ACL は<strong>送信元のアドレスしか見ない</strong>。PC2 の近く（Gi0/0 の in）で止めると、PC2 の<strong>すべての通信</strong>（インターネットも）が止まってしまう。<br>だから標準 ACL は<strong>宛先の近く</strong>に置く。サーバの LAN へ出ていくところ（Gi0/1 の out）で止めれば、ほかの宛先には影響しない。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "access-list 10 deny host 192.168.1.20   ! PC2 を止める",
          "access-list 10 permit any   ! ほかは通す（最後の見えない deny に注意）",
          "interface Gi0/1",
          " ip access-group 10 out   ! 宛先（サーバの LAN）に近いところで、出ていくときに",
          " end",
          "show ip interface Gi0/1   ! Outgoing access list is 10",
        ] },
      ],
    },

    vty: {
      title: "ルータへのログインを守る",
      device: "router",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="管理用のLANと社員のLANがR1につながる"><path class="ln" d="M170 70 H245 M395 70 H470"/><rect class="pc" x="10" y="40" width="160" height="60" rx="8"/><text class="t" x="90" y="64" text-anchor="middle">管理用の LAN</text><text class="s" x="90" y="84" text-anchor="middle">管理 PC 10.0.99.10</text><rect class="sw" x="245" y="42" width="150" height="56" rx="18"/><text class="t" x="320" y="66" text-anchor="middle">R1</text><text class="s" x="320" y="84" text-anchor="middle">VTY（SSH）</text><rect class="pc" x="470" y="40" width="160" height="60" rx="8"/><text class="t" x="550" y="64" text-anchor="middle">社員の LAN</text><text class="s" x="550" y="84" text-anchor="middle">PC 192.168.1.10</text><text class="s" x="237" y="62" text-anchor="end">Gi0/0</text><text class="s" x="403" y="62">Gi0/1</text><text class="s" x="320" y="140" text-anchor="middle">R1 にログインできるのは、管理用の LAN から SSH だけ</text></svg>',
      lead: "R1 に SSH でログインできるようにし、管理用の LAN からだけ入れるようにする。Telnet は使わせない。",
      facts: [["Gi0/0", "10.0.99.1/24 → 管理用の LAN（管理 PC 10.0.99.10）"], ["Gi0/1", "192.168.1.1/24 → 社員の LAN（PC 192.168.1.10）"], ["ユーザ", "admin（パスワード Cisco123）を作る"]],
      goals: [
        "SSH を使えるようにする（ドメイン名、RSA の鍵、SSH v2）",
        "ユーザ admin を作り、そのユーザでログインさせる（login local）",
        "VTY では SSH だけを許す（Telnet は止める）",
        "管理用の LAN（10.0.99.0/24）からだけログインできるようにする",
      ],
      links: { "Gi0/0": { hosts: ["10.0.99.10"] }, "Gi0/1": { hosts: ["192.168.1.10"] } },
      flows: [
        { name: "adminSsh", label: "管理 PC → R1 に SSH", src: "10.0.99.10", from: "Gi0/0", vty: true, proto: "ssh", v2: true },
        { name: "adminTelnet", label: "管理 PC → R1 に Telnet", src: "10.0.99.10", from: "Gi0/0", vty: true, proto: "telnet" },
        { name: "userSsh", label: "社員の PC → R1 に SSH", src: "192.168.1.10", from: "Gi0/1", vty: true, proto: "ssh", v2: true },
      ],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.99.1", "255.255.255.0");
        setIp(st, "Gi0/1", "192.168.1.1", "255.255.255.0");
      },
      checks: [
        ["管理 PC から SSH でログインできる", (st) => flowOk(st, "adminSsh")],
        ["管理 PC からでも Telnet はできない", (st) => !flowOk(st, "adminTelnet")],
        ["社員の PC からは SSH でもログインできない", (st) => !flowOk(st, "userSsh")],
        ["ユーザ admin がいて、login local で認証している", (st) => !!st.users.admin && st.lines.vty.login === "local"],
        ["SSH v2（ip ssh version 2）", (st) => st.sshVer === 2],
      ],
      hint:
        "<p>SSH には <strong>ドメイン名</strong>（<code>ip domain-name</code>）と <strong>RSA の鍵</strong>（<code>crypto key generate rsa modulus 2048</code>）が要る。<br>VTY の設定は <code>line vty 0 4</code> の中で、<code>login local</code>・<code>transport input ssh</code>。<br>入ってよい送信元は標準 ACL で決め、VTY には <code>access-class 10 in</code> で付ける（インタフェースの <code>ip access-group</code> ではない）。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "ip domain-name example.local   ! RSA の鍵の名前に使う",
          "crypto key generate rsa modulus 2048   ! SSH に必要な鍵を作る",
          "ip ssh version 2   ! SSH v2 だけにする",
          "username admin secret Cisco123   ! ログインに使うユーザ",
          "access-list 10 permit 10.0.99.0 0.0.0.255   ! 管理用の LAN",
          "line vty 0 4",
          " login local   ! ローカルのユーザで認証",
          " transport input ssh   ! SSH だけ（Telnet は止める）",
          " access-class 10 in   ! 管理用の LAN からだけ",
          " end",
          "show ip ssh   ! SSH Enabled - version 2.0",
        ] },
      ],
    },



    copp: {
      title: "CoPP でルーター自身を守る",
      device: "router",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="管理PCがR1のGi0/0側、ISPと攻撃者がGi0/1側にいる構成"><path class="ln" d="M170 62 H250 M390 56 L470 37 M390 68 L470 97"/><rect class="pc" x="20" y="40" width="150" height="44" rx="8"/><text class="t" x="95" y="60" text-anchor="middle">管理 PC</text><text class="s" x="95" y="76" text-anchor="middle">10.0.99.10</text><rect class="sw" x="250" y="34" width="140" height="56" rx="18"/><text class="t" x="320" y="58" text-anchor="middle">R1</text><text class="s" x="320" y="76" text-anchor="middle">守りたいのは CPU</text><rect class="pc" x="470" y="20" width="160" height="34" rx="8"/><text class="s" x="550" y="42" text-anchor="middle">ISP 203.0.113.2（BGP）</text><rect class="pc" x="470" y="80" width="160" height="34" rx="8"/><text class="s" x="550" y="102" text-anchor="middle">攻撃者 198.51.100.50</text><text class="s" x="244" y="108" text-anchor="end">Gi0/0</text><text class="s" x="396" y="108">Gi0/1</text><text class="s" x="320" y="156" text-anchor="middle">R1 宛ての通信（SSH・ping・BGP）を、control-plane の入口で種類ごとに制限する</text></svg>',
      lead: "R1 の CPU を守るため、R1 宛ての通信を CoPP で制限する。SSH は管理用の LAN からだけ通し、ping は少しだけ通す。",
      facts: [["Gi0/0", "10.0.99.1/24 → 管理用の LAN（管理 PC 10.0.99.10）"], ["Gi0/1", "203.0.113.1/30 → ISP（203.0.113.2）。ISP とは BGP を張っている。インターネットの攻撃者 198.51.100.50 もここから来る"], ["SSH", "VTY の設定は済んでいる"]],
      goals: [
        "管理用の LAN（10.0.99.0/24）からの SSH を拾うクラスと、それ以外からの SSH を拾うクラスを作る（拡張 ACL を class-map で参照する）",
        "R1 宛ての ICMP（ping）を拾うクラスを作る",
        "ポリシーで、管理用の LAN からの SSH はそのまま通し、それ以外の SSH は drop、ICMP は police で 8000 bps に絞る（超えた分は捨てる）",
        "control-plane に input で付け、「通信を試す」と show policy-map control-plane で確かめる",
      ],
      links: { "Gi0/0": { hosts: ["10.0.99.10"] }, "Gi0/1": { hosts: ["203.0.113.2"] } },
      flows: [
        { name: "mgmtSsh", label: "管理 PC（10.0.99.10）→ R1 に SSH", src: "10.0.99.10", dst: "10.0.99.1", from: "Gi0/0", cp: true, proto: "tcp", dport: 22 },
        { name: "netSsh", label: "攻撃者（198.51.100.50）→ R1 に SSH", src: "198.51.100.50", dst: "203.0.113.1", from: "Gi0/1", cp: true, proto: "tcp", dport: 22 },
        { name: "flood", label: "攻撃者 → R1 に大量の ping（2 Mbps）", src: "198.51.100.50", dst: "203.0.113.1", from: "Gi0/1", cp: true, proto: "icmp", bps: 2000000 },
        { name: "bgp", label: "ISP（203.0.113.2）→ R1 の BGP（TCP 179）", src: "203.0.113.2", dst: "203.0.113.1", from: "Gi0/1", cp: true, proto: "tcp", dport: 179 },
      ],
      setup(st) {
        setIp(st, "Gi0/0", "10.0.99.1", "255.255.255.0");
        setIp(st, "Gi0/1", "203.0.113.1", "255.255.255.252");
      },
      checks: [
        ["管理 PC → R1 の SSH は通る", (st) => coppOf(st, "mgmtSsh").ok],
        ["攻撃者 → R1 の SSH は捨てる", (st) => !coppOf(st, "netSsh").ok],
        ["大量の ping は police 8000 bps で絞り、超えた分は捨てる", (st) => { const r = coppOf(st, "flood"); return !!r.cls && !!r.cls.police && r.cls.police.rate === 8000 && r.cls.police.conform === "transmit" && r.cls.police.exceed === "drop"; }],
        ["ISP との BGP（TCP 179）は止めていない", (st) => coppOf(st, "bgp").ok],
        ["control-plane に input で付いている", (st) => !!st.cpPolicy && !!st.pmaps[st.cpPolicy]],
      ],
      hint:
        "<p>CoPP も QoS と同じ <strong>MQC</strong>。ACL（何を拾うか）→ <code>class-map</code>（<code>match access-group name ACL名</code>）→ <code>policy-map</code>（クラスごとの扱い）→ <code>control-plane</code> の中で <code>service-policy input</code>。<br>クラスは<strong>上から順に</strong>見る。管理用の LAN の SSH のクラスを、ほかの SSH のクラスより<strong>上</strong>に書く。<br>扱いを何も書かないクラスは、そのまま通す。BGP など、どのクラスにも入らない通信は class-default に入り、そのまま通る。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "ip access-list extended COPP-SSH-MGMT",
          " permit tcp 10.0.99.0 0.0.0.255 any eq 22   ! 管理用の LAN からの SSH",
          "ip access-list extended COPP-SSH",
          " permit tcp any any eq 22   ! すべての SSH",
          "ip access-list extended COPP-ICMP",
          " permit icmp any any   ! ping など",
          "class-map match-all CM-SSH-MGMT",
          " match access-group name COPP-SSH-MGMT",
          "class-map match-all CM-SSH",
          " match access-group name COPP-SSH",
          "class-map match-all CM-ICMP",
          " match access-group name COPP-ICMP",
          "policy-map PM-COPP",
          " class CM-SSH-MGMT   ! 何も書かない → そのまま通す（上に置く）",
          " class CM-SSH",
          "  drop   ! 管理用の LAN 以外からの SSH は捨てる",
          " class CM-ICMP",
          "  police 8000 conform-action transmit exceed-action drop   ! 8 kbps を超えた分は捨てる",
          "control-plane",
          " service-policy input PM-COPP   ! CPU に向かう入口に付ける",
          " end",
          "show policy-map control-plane   ! クラスごとに、通した数と捨てた数",
        ] },
      ],
    },

    // ---------------------------------------------------------------- ネットワーク保証
    span: {
      title: "SPAN で通信をコピーする",
      figure: '<svg viewBox="0 0 640 180" role="img" aria-label="SW1のGi1/0/1にファイルサーバ、Gi1/0/2に社員のPC、Gi1/0/24に解析用のPC"><path class="ln" d="M170 44 L235 80 M170 136 L235 100 M405 90 H470"/><rect class="pc" x="20" y="24" width="150" height="40" rx="8"/><text class="s" x="95" y="49" text-anchor="middle">ファイルサーバ</text><rect class="pc" x="20" y="116" width="150" height="40" rx="8"/><text class="s" x="95" y="141" text-anchor="middle">社員の PC</text><rect class="sw" x="235" y="62" width="170" height="56" rx="10"/><text class="t" x="320" y="95" text-anchor="middle">SW1</text><rect class="pc" x="470" y="66" width="150" height="48" rx="8"/><text class="t" x="545" y="87" text-anchor="middle">解析用の PC</text><text class="s" x="545" y="104" text-anchor="middle">Wireshark</text><text class="s" x="214" y="52" text-anchor="middle">Gi1/0/1</text><text class="s" x="214" y="140" text-anchor="middle">Gi1/0/2</text><text class="s" x="437" y="82" text-anchor="middle">Gi1/0/24</text><text class="s" x="320" y="170" text-anchor="middle">サーバのポート（Gi1/0/1）の送受信を、Gi1/0/24 にコピーする</text></svg>',
      lead: "ファイルサーバとの通信が遅いという相談。サーバのポートの通信を、解析用の PC にコピーして調べる。",
      facts: [["Gi1/0/1", "ファイルサーバ（VLAN 10）"], ["Gi1/0/2", "社員の PC（VLAN 10）"], ["Gi1/0/24", "解析用の PC（Wireshark を起動済み）"]],
      goals: [
        "SPAN のセッション 1 を作り、Gi1/0/1 の送受信の両方をコピー元にする",
        "コピー先を Gi1/0/24（解析用の PC）にする",
        "show monitor session 1 で確かめる",
        "show interfaces status で、Gi1/0/24 がふだんの通信をしない状態（monitoring）になったことを確かめる",
      ],
      links: { "Gi1/0/1": { hosts: ["192.168.10.5"] }, "Gi1/0/2": { hosts: ["192.168.10.11"] }, "Gi1/0/24": { hosts: ["192.168.10.99"] } },
      setup(st) {
        st.vlans.set(10, "SALES");
        ["Gi1/0/1", "Gi1/0/2", "Gi1/0/24"].forEach((k) => { st.ifs[k].mode = "access"; st.ifs[k].access = 10; });
      },
      checks: [
        ["セッション 1 のコピー元が Gi1/0/1（送受信の両方）", (st) => { const m = st.mon[1]; return !!m && m.src.length === 1 && m.src[0].ifk === "Gi1/0/1" && m.src[0].dir === "both"; }],
        ["セッション 1 のコピー先が Gi1/0/24", (st) => !!st.mon[1] && st.mon[1].dst === "Gi1/0/24"],
        ["社員の PC のポート（Gi1/0/2）はコピー先にしていない", (st) => !isMonDst(st, "Gi1/0/2")],
      ],
      hint:
        "<p>コピー元は <code>monitor session 1 source interface Gi1/0/1 both</code>、コピー先は <code>monitor session 1 destination interface Gi1/0/24</code>。<br>both（送受信）は書かなくても既定で both。rx は受信だけ、tx は送信だけ。<br>コピー先のポートは、ふだんの通信をしなくなる（解析用の PC は、そのポートではネットワークを使えない）。</p>",
      answer: [
        { dev: "SW1", lines: [
          "enable",
          "configure terminal",
          "monitor session 1 source interface Gi1/0/1 both   ! コピー元（送受信の両方）",
          "monitor session 1 destination interface Gi1/0/24   ! コピー先（解析用の PC）",
          "end",
          "show monitor session 1   ! Source Ports の Both に Gi1/0/1、Destination Ports に Gi1/0/24",
          "show interfaces status   ! Gi1/0/24 は monitoring",
        ] },
      ],
    },

    ipsla: {
      title: "IP SLA で回線を切り替える",
      device: "router",
      figure: '<svg viewBox="0 0 640 210" role="img" aria-label="R1がISP1とISP2につながり、ISP1の先のインターネットに8.8.8.8がある構成"><path class="ln" d="M140 105 H190 M300 92 L380 48 M300 118 L380 162 M490 48 L530 86 M490 162 L530 124"/><rect class="pc" x="20" y="84" width="120" height="42" rx="8"/><text class="s" x="80" y="103" text-anchor="middle">LAN</text><text class="s" x="80" y="118" text-anchor="middle">192.168.1.0/24</text><rect class="sw" x="190" y="80" width="110" height="50" rx="18"/><text class="t" x="245" y="110" text-anchor="middle">R1</text><rect class="box" x="380" y="26" width="110" height="44" rx="18"/><text class="t" x="435" y="53" text-anchor="middle">ISP1</text><rect class="box" x="380" y="140" width="110" height="44" rx="18"/><text class="t" x="435" y="167" text-anchor="middle">ISP2</text><rect class="pc" x="530" y="80" width="100" height="50" rx="8"/><text class="t" x="580" y="101" text-anchor="middle">インターネット</text><text class="s" x="580" y="118" text-anchor="middle">8.8.8.8</text><text class="s" x="340" y="58" text-anchor="end">Gi0/0 .2</text><text class="s" x="340" y="160" text-anchor="end">Gi0/1 .2</text><text class="s" x="375" y="20" text-anchor="end">203.0.113.0/30（.1 が ISP1）</text><text class="s" x="375" y="200" text-anchor="end">198.51.100.0/30（.1 が ISP2）</text><text class="s" x="512" y="40">ISP1 の Gi0/1</text></svg>',
      lead: "ふだんは ISP1 を使い、ISP1 の先が切れたら ISP2 に切り替える。R1 と ISP1 の間のリンクは生きたまま、ISP1 の上流だけが切れることがある。",
      facts: [["Gi0/0", "203.0.113.2/30 → ISP1（203.0.113.1）"], ["Gi0/1", "198.51.100.2/30 → ISP2（198.51.100.1）"], ["Gi0/2", "192.168.1.1/24 → LAN"], ["既定経路", "ip route 0.0.0.0 0.0.0.0 203.0.113.1（設定済み。ISP1 の上流が切れても消えない）"]],
      goals: [
        "ISP1 の先の 8.8.8.8 に、10 秒ごとに ping を打つ IP SLA 1 を作り、いますぐ測り始める（ずっと）",
        "IP SLA 1 の結果（届くかどうか）を見るトラッキング 1 を作る",
        "ISP1 経由の既定経路を track 1 付きにし、ISP2 経由の予備の既定経路（AD 10）を足す",
        "8.8.8.8 への ping がいつも ISP1 を通るように、8.8.8.8/32 の静的経路を ISP1 向けに足す",
        "ISP1 のタブで Gi0/1（ISP1 の上流）を shutdown し、既定経路が ISP2 経由に変わるのを確かめる。no shutdown で戻す",
      ],
      links: { "Gi0/2": { lan: true, hosts: ["192.168.1.10"] } },
      devices: {
        ISP1: {
          links: { "Gi0/1": { internet: true, hosts: ["8.8.8.8"] } },
          setup(st) { setIp(st, "Gi0/0", "203.0.113.1", "255.255.255.252"); setIp(st, "Gi0/1", "100.64.1.1", "255.255.255.252"); },
        },
        ISP2: {
          links: { "Gi0/1": { internet: true, hosts: ["8.8.8.8"] } },
          setup(st) { setIp(st, "Gi0/0", "198.51.100.1", "255.255.255.252"); setIp(st, "Gi0/1", "100.64.2.1", "255.255.255.252"); },
        },
      },
      conns: [["R1", "Gi0/0", "ISP1", "Gi0/0"], ["R1", "Gi0/1", "ISP2", "Gi0/0"]],
      setup(st) {
        setIp(st, "Gi0/0", "203.0.113.2", "255.255.255.252");
        setIp(st, "Gi0/1", "198.51.100.2", "255.255.255.252");
        setIp(st, "Gi0/2", "192.168.1.1", "255.255.255.0");
        st.statics.push({ net: "0.0.0.0", len: 0, nh: "203.0.113.1" });
      },
      checks: [
        ["IP SLA 1 が 8.8.8.8 に icmp-echo で、動いている", (st) => !!st.slas[1] && st.slas[1].target === "8.8.8.8" && st.slas[1].scheduled],
        ["track 1 が IP SLA 1 を見ている", (st) => !!st.tracks[1] && st.tracks[1].sla === 1],
        ["ISP1 経由の既定経路に track 1、ISP2 経由は AD を大きくした予備", (st) =>
          st.statics.some((r) => r.len === 0 && r.nh === "203.0.113.1" && r.track === 1) && !st.statics.some((r) => r.len === 0 && r.nh === "203.0.113.1" && r.track == null) &&
          st.statics.some((r) => r.len === 0 && r.nh === "198.51.100.1" && r.ad > 1 && r.track == null)],
        ["8.8.8.8/32 が ISP1（203.0.113.1）向け", (st) => st.statics.some((r) => r.net === "8.8.8.8" && r.len === 32 && r.nh === "203.0.113.1" && r.track == null)],
        ["ISP1 の上流が切れたとき、既定経路が ISP2 経由に変わった", (st) => !!st.seenDefault && st.seenDefault.has("198.51.100.1")],
        ["いまは ISP1 の上流が戻り、既定経路が ISP1 経由", (st) => { const i1 = st.world.devs.ISP1; const d = rib(st).find((r) => r.len === 0 && r.via); return linkUp(i1, "Gi0/1") && !!d && d.via[0].ip === "203.0.113.1"; }],
      ],
      hint:
        "<p>IP SLA は <code>ip sla 1</code> → <code>icmp-echo 8.8.8.8 source-interface Gi0/0</code> → <code>frequency 10</code>。作っただけでは動かないので、<code>ip sla schedule 1 life forever start-time now</code> で測り始める。<br>結果を見るのは <code>track 1 ip sla 1 reachability</code>。静的経路の最後に <code>track 1</code> を付けると、届かないときは経路が消える。<br>予備の経路は AD を大きくする（<code>ip route 0.0.0.0 0.0.0.0 198.51.100.1 10</code>）。ふだんは隠れていて、ISP1 側が消えたときだけ載る（浮動静的経路）。<br>8.8.8.8/32 の経路がないと、切り替わったあとの ping は ISP2 を通って届くので、track が戻り、また ISP1 に戻って届かなくなる……をくり返す。</p>",
      answer: [
        { dev: "R1", note: "IP SLA・トラッキング・静的経路", lines: [
          "enable",
          "configure terminal",
          "ip sla 1",
          " icmp-echo 8.8.8.8 source-interface Gi0/0   ! ISP1 の先に ping を打つ",
          " frequency 10   ! 10 秒ごと",
          " exit",
          "ip sla schedule 1 life forever start-time now   ! いますぐ、ずっと測る",
          "track 1 ip sla 1 reachability   ! 届くかどうかを見張る",
          " exit",
          "ip route 0.0.0.0 0.0.0.0 203.0.113.1 track 1   ! 届かなければ消える",
          "ip route 0.0.0.0 0.0.0.0 198.51.100.1 10   ! 予備（AD 10。ふだんは隠れている）",
          "ip route 8.8.8.8 255.255.255.255 203.0.113.1   ! ping はいつも ISP1 を通す",
          "end",
          "show ip sla statistics   ! return code: OK",
          "show track   ! Reachability is Up",
          "show ip route static   ! 既定経路は 203.0.113.1 経由",
        ] },
        { dev: "ISP1", note: "タブで ISP1 に切り替えて、上流が切れたつもり", lines: [
          "enable",
          "configure terminal",
          "interface Gi0/1",
          " shutdown   ! R1 との間のリンクは生きたまま",
          " end",
        ] },
        { dev: "R1", note: "R1 に戻って確かめる", lines: [
          "show track   ! Reachability is Down",
          "show ip route static   ! 既定経路が 198.51.100.1 経由 [10/0] に変わった",
        ] },
        { dev: "ISP1", note: "ISP1 の上流を戻す", lines: [
          "configure terminal",
          "interface Gi0/1",
          " no shutdown",
          " end",
        ] },
        { dev: "R1", note: "R1 で、ISP1 に戻ったことを確かめる", lines: [
          "show ip route static   ! 既定経路が 203.0.113.1 経由に戻った",
        ] },
      ],
    },

    "syslog-snmp": {
      title: "syslog と SNMPv3 で監視する",
      device: "router",
      figure: '<svg viewBox="0 0 640 150" role="img" aria-label="R1のGi0/0側の管理用LANに監視サーバがある構成"><path class="ln" d="M190 70 H290 M430 70 H500"/><rect class="pc" x="20" y="46" width="170" height="48" rx="8"/><text class="t" x="105" y="67" text-anchor="middle">監視サーバ</text><text class="s" x="105" y="84" text-anchor="middle">10.0.99.50</text><rect class="sw" x="290" y="42" width="140" height="56" rx="18"/><text class="t" x="360" y="76" text-anchor="middle">R1</text><rect class="pc" x="500" y="50" width="120" height="40" rx="8"/><text class="s" x="560" y="75" text-anchor="middle">社員の LAN</text><text class="s" x="284" y="62" text-anchor="end">Gi0/0</text><text class="s" x="436" y="62">Gi0/1</text><text class="s" x="320" y="136" text-anchor="middle">R1 のログ（syslog）と SNMP の通知を、監視サーバに送る</text></svg>',
      lead: "R1 を監視サーバで見張れるようにする。ログは大事なものだけを送り、SNMP は暗号化できる v3 に切り替える。",
      facts: [["Gi0/0", "10.0.99.1/24 → 管理用の LAN（監視サーバ 10.0.99.50。syslog と SNMP のマネージャ）"], ["Gi0/1", "192.168.1.1/24 → 社員の LAN"], ["SNMP", "いまは v2c のコミュニティ public（RO）で見ている"]],
      goals: [
        "syslog を 10.0.99.50 に送る。送るのは warnings（4）より重大なものだけにする",
        "ログの時刻を、起動からの時間ではなく日付と時刻（ミリ秒まで）にする",
        "SNMPv3 のグループ NMS-GROUP を、認証と暗号化をする形（priv）で作る",
        "ユーザ nmsuser を NMS-GROUP に入れる（認証 SHA、暗号化 AES 128。パスワードは自由）",
        "SNMP の通知を 10.0.99.50 に v3（priv）、ユーザ nmsuser で送る",
        "v2c のコミュニティ public を消す",
      ],
      links: { "Gi0/0": { hosts: ["10.0.99.50"] }, "Gi0/1": { lan: true, hosts: ["192.168.1.10"] } },
      setup(st) {
        setIp(st, "Gi0/0", "10.0.99.1", "255.255.255.0");
        setIp(st, "Gi0/1", "192.168.1.1", "255.255.255.0");
        st.snmpComms.public = { rw: false, acl: null };
      },
      checks: [
        ["syslog を 10.0.99.50 に送っている", (st) => st.logHosts.includes("10.0.99.50")],
        ["送るのは warnings（4）まで", (st) => st.logTrap === 4],
        ["ログの時刻が日付と時刻（ミリ秒まで）", (st) => st.tsLog === "msec"],
        ["NMS-GROUP が v3 の priv", (st) => !!st.snmpGroups["NMS-GROUP"] && st.snmpGroups["NMS-GROUP"].sec === "priv"],
        ["nmsuser が NMS-GROUP にいて、SHA と AES 128", (st) => { const u = st.snmpUsers.nmsuser; return !!u && u.group === "NMS-GROUP" && u.auth === "sha" && u.priv === "aes128"; }],
        ["通知を 10.0.99.50 に v3 priv（nmsuser）で送る", (st) => st.snmpHosts.some((h) => h.ip === "10.0.99.50" && h.ver === "3" && h.sec === "priv" && h.name === "nmsuser")],
        ["v2c のコミュニティが残っていない", (st) => !Object.keys(st.snmpComms).length],
      ],
      hint:
        "<p>syslog の送り先は <code>logging host 10.0.99.50</code>、送る重大度は <code>logging trap warnings</code>（数字の 4 でもよい。4 以下＝より重大なものが送られる）。<br>時刻は <code>service timestamps log datetime msec</code>。<br>SNMPv3 は、先に <code>snmp-server group NMS-GROUP v3 priv</code> でグループを作り、<code>snmp-server user nmsuser NMS-GROUP v3 auth sha パスワード priv aes 128 パスワード</code> でユーザを入れる。<br>通知の送り先は <code>snmp-server host 10.0.99.50 version 3 priv nmsuser</code>。コミュニティは <code>no snmp-server community public</code> で消す。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "logging host 10.0.99.50   ! syslog の送り先",
          "logging trap warnings   ! 4（warnings）以下＝重大なものだけ送る",
          "service timestamps log datetime msec   ! ログに日付と時刻（ミリ秒まで）",
          "snmp-server group NMS-GROUP v3 priv   ! 認証と暗号化をするグループ",
          "snmp-server user nmsuser NMS-GROUP v3 auth sha Auth-Pass1 priv aes 128 Priv-Pass1   ! パスワードは show running-config に出ない",
          "snmp-server host 10.0.99.50 version 3 priv nmsuser   ! 通知の送り先",
          "snmp-server enable traps   ! 通知を出す",
          "no snmp-server community public   ! 平文の v2c はやめる",
          "end",
          "show logging   ! Trap logging: level warnings、Logging to 10.0.99.50",
          "show snmp user   ! Authentication Protocol: SHA、Privacy Protocol: AES128",
          "show snmp group   ! security model:v3 priv",
        ] },
      ],
    },

    // ---------------------------------------------------------------- 自動化
    eem: {
      title: "EEM で障害に自動で対応する",
      device: "router",
      figure: '<svg viewBox="0 0 640 190" role="img" aria-label="R1のGi0/0が主回線でISP1へ、Gi0/1が予備の回線でISP2へつながる構成"><path class="ln" d="M140 95 H200 M330 82 L420 44 M330 108 L420 146"/><rect class="pc" x="20" y="74" width="120" height="42" rx="8"/><text class="s" x="80" y="93" text-anchor="middle">LAN</text><text class="s" x="80" y="108" text-anchor="middle">192.168.1.0/24</text><rect class="sw" x="200" y="66" width="130" height="58" rx="18"/><text class="t" x="265" y="92" text-anchor="middle">R1</text><text class="s" x="265" y="110" text-anchor="middle">EEM で見張る</text><rect class="box" x="420" y="22" width="200" height="44" rx="18"/><text class="t" x="520" y="42" text-anchor="middle">ISP1（主回線）</text><text class="s" x="520" y="58" text-anchor="middle">203.0.113.1</text><rect class="pc" x="420" y="124" width="200" height="44" rx="8"/><text class="t" x="520" y="144" text-anchor="middle">ISP2（予備の回線）</text><text class="s" x="520" y="160" text-anchor="middle">198.51.100.1</text><text class="s" x="372" y="52" text-anchor="end">Gi0/0</text><text class="s" x="372" y="150" text-anchor="end">Gi0/1（shutdown）</text></svg>',
      lead: "WAN の主回線（Gi0/0）が落ちたら、予備の回線（Gi0/1）を自動で no shutdown し、ログに残す。夜中でも人が操作しなくて済むようにする。",
      facts: [["Gi0/0", "203.0.113.2/30 → 主回線（ISP1）"], ["Gi0/1", "198.51.100.2/30 → 予備の回線（ISP2）。ふだんは shutdown にしている"], ["Gi0/2", "192.168.1.1/24 → LAN"]],
      goals: [
        "EEM のアプレット WAN-BACKUP を作る",
        "Gi0/0 の line protocol が down になったログ（%LINEPROTO-5-UPDOWN）をきっかけに動くようにする",
        "動いたら Gi0/1 を no shutdown し、WAN backup enabled というログを出す",
        "Gi0/0 を shutdown して、Gi0/1 が自動で up になることを確かめる（show event manager history events）",
      ],
      links: { "Gi0/0": { hosts: ["203.0.113.1"] }, "Gi0/1": { hosts: ["198.51.100.1"] }, "Gi0/2": { lan: true, hosts: ["192.168.1.10"] } },
      setup(st) {
        setIp(st, "Gi0/0", "203.0.113.2", "255.255.255.252");
        setIp(st, "Gi0/1", "198.51.100.2", "255.255.255.252");
        st.ifs["Gi0/1"].shut = true;
        setIp(st, "Gi0/2", "192.168.1.1", "255.255.255.0");
      },
      checks: [
        ["アプレット WAN-BACKUP が、syslog のイベントで登録されている", (st) => { const a = st.applets["WAN-BACKUP"]; return !!a && !!a.ev && a.ev.type === "syslog"; }],
        ["パターンが Gi0/0 の line protocol の down に一致し、Gi0/1 の down や Gi0/0 の up には一致しない", (st) => {
          const a = st.applets["WAN-BACKUP"];
          if (!a || !a.ev || a.ev.type !== "syslog") return false;
          const p = a.ev.pattern;
          return eemMatch(p, "%LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0/0, changed state to down") && !eemMatch(p, "%LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0/1, changed state to down") && !eemMatch(p, "%LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0/0, changed state to up");
        }],
        ["Gi0/0 が落ちたとき、アプレットが最後まで動き、Gi0/1 が no shutdown になった", (st) => st.eemHist.some((h) => h.name === "WAN-BACKUP" && h.ok) && !st.ifs["Gi0/1"].shut],
        ["アプレットが WAN backup enabled のログを出した", (st) => st.eemSaid.some((m) => /WAN backup enabled/i.test(m))],
      ],
      hint:
        "<p>アプレットは <code>event manager applet WAN-BACKUP</code> で作る。きっかけは <code>event syslog pattern \"GigabitEthernet0/0, changed state to down\"</code>（ログの一部に一致すればよい。正規表現）。<br>コマンドは <code>action 1.0 cli command \"enable\"</code> のように1つずつ書く。EEM の CLI は<strong>ユーザ EXEC から始まる</strong>ので、最初に enable がないと configure terminal が通らない。<br>ログは <code>action 6.0 syslog msg \"WAN backup enabled\"</code>。<br>ラベルは<strong>文字として</strong>並べられる（10 は 2 より前）。1.0、2.0 … のように書くと安全。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "event manager applet WAN-BACKUP",
          ' event syslog pattern "GigabitEthernet0/0, changed state to down"   ! このログが出たら動く',
          ' action 1.0 cli command "enable"   ! EEM の CLI はユーザ EXEC から始まる',
          ' action 2.0 cli command "configure terminal"',
          ' action 3.0 cli command "interface GigabitEthernet0/1"',
          ' action 4.0 cli command "no shutdown"   ! 予備の回線を開ける',
          ' action 5.0 cli command "end"',
          ' action 6.0 syslog msg "WAN backup enabled"   ! %HA_EM-6-LOG で出る',
          " exit",
          "interface Gi0/0",
          " shutdown   ! 主回線が落ちたつもり",
          " end",
          "show event manager history events   ! Status が success",
          "show ip interface brief   ! Gi0/1 が up/up",
        ] },
      ],
    },

    // ---------------------------------------------------------------- 仮想化
    vrf: {
      title: "VRF で顧客ごとにテーブルを分ける",
      device: "router",
      figure: '<svg viewBox="0 0 640 170" role="img" aria-label="R1の中にVRF CUST-AとCUST-B。どちらの顧客も192.168.1.0/24"><path class="ln" d="M170 70 H235 M405 70 H470"/><rect class="pc" x="10" y="42" width="160" height="56" rx="8"/><text class="t" x="90" y="66" text-anchor="middle">顧客 A</text><text class="s" x="90" y="84" text-anchor="middle">PC 192.168.1.10</text><rect class="sw" x="235" y="30" width="170" height="80" rx="16"/><text class="t" x="320" y="50" text-anchor="middle">R1</text><rect class="tag" x="245" y="60" width="72" height="22" rx="5"/><text class="s" x="281" y="75" text-anchor="middle">CUST-A</text><rect class="tag" x="323" y="60" width="72" height="22" rx="5"/><text class="s" x="359" y="75" text-anchor="middle">CUST-B</text><rect class="pc" x="470" y="42" width="160" height="56" rx="8"/><text class="t" x="550" y="66" text-anchor="middle">顧客 B</text><text class="s" x="550" y="84" text-anchor="middle">PC 192.168.1.10</text><text class="s" x="227" y="62" text-anchor="end">Gi0/0</text><text class="s" x="413" y="62">Gi0/1</text><text class="s" x="320" y="140" text-anchor="middle">どちらの顧客も 192.168.1.0/24。VRF で別々のテーブルにすれば、同じアドレスを使える</text></svg>',
      lead: "1台のルータ R1 で、2つの顧客のネットワークを分ける。どちらの顧客も 192.168.1.0/24 を使っている。",
      facts: [["Gi0/0", "→ 顧客 A（PC 192.168.1.10）"], ["Gi0/1", "→ 顧客 B（PC 192.168.1.10。A と同じアドレス）"], ["準備", "どちらのインタフェースも、IP アドレスはまだ付けていない（no shutdown 済み）"]],
      goals: [
        "VRF CUST-A と CUST-B を作り、IPv4 で使えるようにする",
        "Gi0/0 を CUST-A、Gi0/1 を CUST-B に入れ、どちらにも 192.168.1.1/24 を付ける",
        "ping vrf で、どちらの顧客の PC（192.168.1.10）にも届くことを確かめる",
        "show ip route vrf で、テーブルが分かれていることを確かめる",
      ],
      links: { "Gi0/0": { hosts: ["192.168.1.10"] }, "Gi0/1": { hosts: ["192.168.1.10"] } },
      setup(st) {
        st.ifs["Gi0/0"].shut = false;
        st.ifs["Gi0/1"].shut = false;
      },
      checks: [
        ["VRF CUST-A と CUST-B があり、IPv4 を使える", (st) => ["CUST-A", "CUST-B"].every((n) => st.vrfs[n] && st.vrfs[n].af)],
        ["Gi0/0 が CUST-A で 192.168.1.1/24", (st) => { const c = st.ifs["Gi0/0"]; return c.vrf === "CUST-A" && !!c.ip && c.ip.addr === "192.168.1.1" && c.ip.mask === "255.255.255.0"; }],
        ["Gi0/1 が CUST-B で 192.168.1.1/24", (st) => { const c = st.ifs["Gi0/1"]; return c.vrf === "CUST-B" && !!c.ip && c.ip.addr === "192.168.1.1" && c.ip.mask === "255.255.255.0"; }],
        ["どちらの顧客の PC にも届く（ping vrf）", (st) => ["CUST-A", "CUST-B"].every((n) => pingVrf(st, n, "192.168.1.10")[2] === "!!!!!")],
      ],
      hint:
        "<p>VRF は <code>vrf definition CUST-A</code> で作り、中で <code>address-family ipv4</code> → <code>exit-address-family</code>（これで IPv4 に使える）。<br>インタフェースでは<strong>先に</strong> <code>vrf forwarding CUST-A</code>、<strong>そのあとで</strong> <code>ip address</code>。順番が逆だと、VRF に入れたときに IP アドレスが消える。<br>確かめるときは、VRF の名前を付けて <code>show ip route vrf CUST-A</code>・<code>ping vrf CUST-A 192.168.1.10</code>。</p>",
      answer: [
        { dev: "R1", lines: [
          "enable",
          "configure terminal",
          "vrf definition CUST-A   ! 顧客 A の VRF",
          " rd 65000:1   ! VRF を見分ける番号（任意）",
          " address-family ipv4   ! IPv4 で使う",
          " exit-address-family",
          "vrf definition CUST-B",
          " rd 65000:2",
          " address-family ipv4",
          " exit-address-family",
          "interface Gi0/0",
          " vrf forwarding CUST-A   ! 先に VRF に入れる（後だと IP アドレスが消える）",
          " ip address 192.168.1.1 255.255.255.0",
          "interface Gi0/1",
          " vrf forwarding CUST-B",
          " ip address 192.168.1.1 255.255.255.0   ! VRF が違うので、同じアドレスでよい",
          " end",
          "show vrf   ! VRF とインタフェースの対応",
          "show ip route vrf CUST-A   ! CUST-A だけのテーブル",
          "ping vrf CUST-A 192.168.1.10   ! 顧客 A の PC に届く",
          "ping vrf CUST-B 192.168.1.10   ! 顧客 B の PC にも届く",
        ] },
      ],
    },

    gre: {
      title: "GRE トンネルで拠点をつなぐ",
      device: "router",
      figure: '<svg viewBox="0 0 640 200" role="img" aria-label="R1とR2がインターネット越しにGREトンネルでつながる"><path class="ln" d="M190 100 H255 M385 100 H450"/><path class="po" d="M120 72 C200 30, 440 30, 520 72"/><text class="s" x="320" y="30" text-anchor="middle">Tunnel0（10.0.0.0/30）を GRE でつなぐ</text><rect class="sw" x="50" y="72" width="140" height="56" rx="18"/><text class="t" x="120" y="96" text-anchor="middle">R1</text><text class="s" x="120" y="114" text-anchor="middle">Gi0/0 203.0.113.1</text><rect class="pc" x="255" y="76" width="130" height="48" rx="24"/><text class="t" x="320" y="105" text-anchor="middle">インターネット</text><rect class="box" x="450" y="72" width="140" height="56" rx="18"/><text class="t" x="520" y="96" text-anchor="middle">R2</text><text class="s" x="520" y="114" text-anchor="middle">Gi0/0 198.51.100.1</text><path class="ln" d="M120 128 V152 M520 128 V152"/><rect class="pc" x="55" y="152" width="130" height="34" rx="8"/><text class="s" x="120" y="174" text-anchor="middle">LAN 192.168.1.0/24</text><rect class="pc" x="455" y="152" width="130" height="34" rx="8"/><text class="s" x="520" y="174" text-anchor="middle">LAN 192.168.2.0/24</text></svg>',
      lead: "インターネットの向こうにある R1 と R2 を GRE トンネルでつなぎ、OSPF で互いの LAN を学ばせる。",
      facts: [["R1 Gi0/0", "203.0.113.1/30 → インターネット（デフォルトルートは設定済み）"], ["R1 Gi0/1", "192.168.1.1/24 → R1 の LAN"], ["R2 Gi0/0", "198.51.100.1/30 → インターネット（デフォルトルートは設定済み）"], ["R2 Gi0/1", "192.168.2.1/24 → R2 の LAN"], ["トンネル", "Tunnel0 に 10.0.0.1/30（R1）・10.0.0.2/30（R2）を使う"]],
      goals: [
        "R1 と R2 に Tunnel0 を作る（送信元は Gi0/0、宛先は相手の Gi0/0 のアドレス）",
        "両方で OSPF を動かし、トンネルと LAN をエリア 0 に入れる",
        "R1 から R2 の LAN（192.168.2.0/24）へ、トンネル経由の経路が載ったことを確かめる",
        "インターネット側（Gi0/0）のネットワークは OSPF に入れない",
      ],
      links: { "Gi0/0": { hosts: ["203.0.113.2"] }, "Gi0/1": { hosts: ["192.168.1.10"] } },
      setup(st) {
        setIp(st, "Gi0/0", "203.0.113.1", "255.255.255.252");
        setIp(st, "Gi0/1", "192.168.1.1", "255.255.255.0");
        st.statics.push({ net: "0.0.0.0", len: 0, nh: "203.0.113.2" });
      },
      devices: {
        R2: {
          links: { "Gi0/0": { hosts: ["198.51.100.2"] }, "Gi0/1": { hosts: ["192.168.2.10"] } },
          setup(st) {
            setIp(st, "Gi0/0", "198.51.100.1", "255.255.255.252");
            setIp(st, "Gi0/1", "192.168.2.1", "255.255.255.0");
            st.statics.push({ net: "0.0.0.0", len: 0, nh: "198.51.100.2" });
          },
        },
      },
      conns: [],
      checks: [
        ["R1 の Tunnel0 が up", (st) => !!st.ifs.Tu0 && linkUp(st, "Tu0")],
        ["R1 と R2 がトンネル越しに OSPF で隣接（FULL）", (st) => ospfAdj(st).some((n) => n.k === "Tu0" && n.full)],
        ["R1 から 192.168.2.0/24 へ、トンネル経由の経路がある", (st) => rib(st).some((r) => r.net === "192.168.2.0" && r.len === 24 && r.via && r.via.some((v) => v.ifk === "Tu0"))],
        ["R2 から 192.168.1.0/24 へ、トンネル経由の経路がある", (st) => { const r2 = st.world.devs.R2; return rib(r2).some((r) => r.net === "192.168.1.0" && r.len === 24 && r.via && r.via.some((v) => v.ifk === "Tu0")); }],
        ["トンネルの宛先へは、インターネット側の道で行く（再帰ルーティングになっていない）", (st) => { const r = lookup(st, "198.51.100.1"); return !!r && r.code === "S" && linkUp(st, "Tu0"); }],
      ],
      hint:
        "<p>トンネルは <code>interface Tunnel0</code> で作り、<code>ip address</code>・<code>tunnel source Gi0/0</code>・<code>tunnel destination 相手のアドレス</code>。<strong>両端で</strong>宛先と送信元が互いに合っていること。<br>OSPF は <code>network 10.0.0.0 0.0.0.3 area 0</code> のように、<strong>トンネルと LAN だけ</strong>を入れる。<br><code>network 0.0.0.0 255.255.255.255 area 0</code> のようにインターネット側まで入れると、トンネルの宛先への経路がトンネルの中を通るようになり（<strong>再帰ルーティング</strong>）、トンネルが落ちる。</p>",
      answer: [
        { dev: "R1", note: "トンネルと OSPF", lines: [
          "enable",
          "configure terminal",
          "interface Tunnel0   ! GRE トンネルのインタフェースを作る",
          " ip address 10.0.0.1 255.255.255.252   ! トンネルの中のアドレス",
          " tunnel source Gi0/0   ! 自分の外側のアドレス（203.0.113.1）",
          " tunnel destination 198.51.100.1   ! 相手（R2）の外側のアドレス",
          "router ospf 1",
          " router-id 1.1.1.1",
          " network 10.0.0.0 0.0.0.3 area 0   ! トンネルで OSPF を動かす",
          " network 192.168.1.0 0.0.0.255 area 0   ! R1 の LAN を広告",
          " end",
        ] },
        { dev: "R2", note: "タブで R2 に切り替える", lines: [
          "enable",
          "configure terminal",
          "interface Tunnel0",
          " ip address 10.0.0.2 255.255.255.252",
          " tunnel source Gi0/0   ! 自分の外側のアドレス（198.51.100.1）",
          " tunnel destination 203.0.113.1   ! 相手（R1）の外側のアドレス",
          "router ospf 1",
          " router-id 2.2.2.2",
          " network 10.0.0.0 0.0.0.3 area 0",
          " network 192.168.2.0 0.0.0.255 area 0   ! R2 の LAN を広告",
          " end",
        ] },
        { dev: "R1", note: "タブで R1 に戻って確かめる", lines: [
          "show ip interface brief   ! Tunnel0 が up up",
          "show ip ospf neighbor   ! 2.2.2.2 が FULL/  -（Tunnel0）",
          "show ip route ospf   ! 192.168.2.0/24 が via 10.0.0.2（Tunnel0）",
          "ping 192.168.2.10   ! R2 の LAN の PC に届く",
        ] },
      ],
    },

  };

  // ---------------------------------------------------------------- 画面
  function prompt(st) {
    if (st.pending) return st.pending.q;
    const m = { user: ">", priv: "#", config: "(config)#", if: st.range ? "(config-if-range)#" : "(config-if)#", vlan: "(config-vlan)#", rospf: "(config-router)#", rbgp: "(config-router)#", nacls: "(config-std-nacl)#", nacle: "(config-ext-nacl)#", line: "(config-line)#", vrfdef: "(config-vrf)#", ipvrf: "(config-vrf)#", vrfaf: "(config-vrf-af)#", reigrp: "(config-router)#", track: "(config-track)#", cmap: "(config-cmap)#", pmap: "(config-pmap)#", pmapc: "(config-pmap-c)#", cp: "(config-cp)#", sla: "(config-ip-sla)#", slaecho: "(config-ip-sla-echo)#", applet: "(config-applet)#" }[st.mode];
    return st.host + m;
  }

  function build(box, lab) {
    box.innerHTML = "";
    const head = el("div", "lab-head", '<span class="lab-tag">やってみる</span><b>' + esc(lab.title) + "</b>");
    // 問題文: 1行の要約 → 構成の図 → 構成の一覧 → やること。IP アドレスやインタフェース名は途中で折り返さない
    const nw = (t) => t.replace(/(\d+\.\d+\.\d+\.\d+(\/\d+)?|Gi\d[\d/]*|Lo\d+|Port-channel\d+|AS \d+)/g, '<span class="nw">$1</span>');
    const fig = lab.figure ? '<figure class="fig lab-fig">' + lab.figure + "</figure>" : "";
    const facts = '<dl class="lab-facts">' + (lab.facts || []).map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + nw(esc(v)) + "</dd>").join("") + "</dl>";
    const task = el("div", "lab-task", '<p class="lab-lead">' + nw(esc(lab.lead)) + "</p>" + fig + facts +
      '<div class="lab-sub">やること</div><ol>' + lab.goals.map((g) => "<li>" + nw(esc(g)) + "</li>").join("") + "</ol>");
    const term = el("div", "term lab-term");
    const bar = el("div", "term-bar", "<span></span><span></span><span></span>");
    const devTabs = el("div", "lab-devs");
    const barTitle = el("b", "", "");
    bar.append(devTabs, barTitle);
    const bMax = el("button", "lab-max", "大きく表示");
    bMax.type = "button";
    bar.appendChild(bMax);
    term.appendChild(bar);
    const screen = el("div", "lab-screen");
    let out = el("div", "lab-out");
    const line = el("div", "lab-line");
    const pr = el("span", "lab-prompt");
    const input = el("input", "lab-in");
    Object.assign(input, { type: "text", spellcheck: false, autocomplete: "off" });
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.setAttribute("aria-label", "コマンドを入力");
    line.append(pr, input);
    screen.append(out, line);
    term.appendChild(screen);

    const actions = el("div", "lab-actions");
    const mk = (label, cls) => { const b = el("button", cls || "", label); b.type = "button"; actions.appendChild(b); return b; };
    const bCheck = mk("答え合わせ", "primary");
    const bHint = mk("ヒント");
    const bAns = mk("模範解答");
    const bReset = mk("最初から");
    if (lab.flows) {
      const bFlow = mk("通信を試す");
      actions.insertBefore(bFlow, bHint);
      bFlow.addEventListener("click", () => {
        syncWorld(world);
        const rs = flowResults(world.devs[world.main], lab.flows);
        result.innerHTML = '<p class="lab-sum">通信の結果（いまの設定で）</p><ul>' +
          rs.map((r) => '<li class="' + (r.ok ? "ok" : "ng") + '">' + esc(r.f.label) + " … " + (r.ok ? "通る" + (r.note ? "（" + esc(r.note) + "）" : "") : "止まる" + (r.why ? "（" + esc(r.why) + "）" : "")) + "</li>").join("") + "</ul>";
        result.hidden = false;
      });
    }
    const result = el("div", "lab-result");
    result.hidden = true;
    const hint = el("div", "callout tip lab-hint", lab.hint);
    hint.dataset.title = "ヒント";
    hint.hidden = true;
    const answer = el("div", "lab-answer");
    answer.hidden = true;
    // 模範解答: 文字の配列ならそのまま1つ、{ dev, note, lines } の配列なら機器ごと・手順ごとに分けて出す
    const blocks = typeof lab.answer[0] === "string" ? [{ title: "模範解答", lines: lab.answer }]
      : lab.answer.map((b, i) => ({ title: "模範解答 " + (lab.answer.length > 1 ? "①②③④⑤⑥"[i] + " " : "") + b.dev + (b.note ? "（" + b.note + "）" : ""), lines: b.lines }));
    blocks.forEach((b) => {
      const pre = el("pre");
      pre.dataset.cli = "config";
      pre.dataset.title = b.title;
      pre.textContent = b.lines.join("\n");
      answer.appendChild(pre);
    });

    // 左の欄（課題・ボタン・結果）。ふだんは中身がそのまま並び、作業画面では左に1列でまとまる
    const side = el("div", "lab-side");
    side.append(head, task, actions, result, hint, answer);
    // 作業画面で左右（狭い画面では上下）の比率を変える仕切り
    const split = el("div", "lab-split");
    split.tabIndex = 0;
    split.setAttribute("role", "separator");
    split.title = "ドラッグで幅を変える（ダブルクリックで元に戻す）";
    box.append(side, split, term);

    let world, st, cur, hist = [], hi = 0;
    const views = {};
    function printTo(n, text, cls) {
      const d = el("div", cls || "");
      d.textContent = text === "" ? "\u00a0" : text;
      views[n].out.appendChild(d);
    }
    // 機器を切り替える（画面・入力の履歴・書きかけの入力は機器ごと）
    function switchTo(n, quiet) {
      if (cur && views[cur]) Object.assign(views[cur], { hist, hi, draft: input.value });
      cur = n;
      st = world.devs[n];
      out = views[n].out;
      hist = views[n].hist;
      hi = views[n].hi;
      world.names.forEach((x) => (views[x].out.hidden = x !== n));
      input.value = quiet ? "" : views[n].draft || "";
      [...devTabs.children].forEach((b) => b.classList.toggle("on", b.dataset.dev === n));
      barTitle.textContent = world.names.length > 1 ? "コンソール" : n + " — コンソール";
      refresh();
      scroll();
    }
    // コマンドのあと: 隣の様子を作り直し、すべての機器のログをそれぞれの画面に出す
    function afterAll(curLogs) {
      syncWorld(world);
      world.names.forEach((n) => {
        const logs = n === cur ? curLogs : [];
        afterCommand(world.devs[n], (m) => logs.push(m));
        if (world.devs[n].dev === "rt" && eemRun(world.devs[n], logs)) { syncWorld(world); afterCommand(world.devs[n], (m) => logs.push(m)); }
        logs.forEach((m) => printTo(n, m, "lab-log"));
      });
      syncWorld(world);
    }

    function print(text, cls) {
      const d = el("div", cls || "");
      d.textContent = text === "" ? " " : text;
      out.appendChild(d);
    }
    function echo(text) {
      const d = el("div");
      d.appendChild(el("span", "lab-p", esc(prompt(st))));
      d.appendChild(document.createTextNode(text));
      out.appendChild(d);
    }
    function scroll() { screen.scrollTop = screen.scrollHeight; }
    function refresh() { pr.textContent = prompt(st); }

    function reset() {
      world = newWorld(lab);
      cur = null;
      screen.querySelectorAll(".lab-out").forEach((e) => e.remove());
      devTabs.innerHTML = "";
      world.names.forEach((n) => {
        const o = el("div", "lab-out");
        screen.insertBefore(o, line);
        views[n] = { out: o, hist: [], hi: 0, draft: "" };
        if (world.names.length > 1) {
          const b = el("button", "", esc(n));
          b.type = "button";
          b.dataset.dev = n;
          b.title = n + " のコンソールに切り替える";
          b.addEventListener("click", (e) => { e.stopPropagation(); switchTo(n); input.focus({ preventScroll: true }); });
          devTabs.appendChild(b);
        }
        const d = world.devs[n];
        printTo(n, "! ? で次に打てる候補、Tab で補完、↑↓ で前に打ったコマンド。右クリックか Ctrl+V で貼り付け。省略形（conf t、" + (d.dev === "rt" ? "int g0/0、sh ip ro" : "int g1/0/24") + "、sh run）も使える", "lab-muted");
        if (world.names.length > 1) printTo(n, "! 上の " + world.names.join("・") + " で機器を切り替えて、それぞれ設定できる。答え合わせは " + world.main + " の状態で見る", "lab-muted");
        printTo(n, "");
      });
      switchTo(world.main, true);
      result.hidden = true;
    }

    // 打ったコマンドをブラウザに覚えておき、リロードしても同じ順で打ち直して続きから再開する
    const KEY = "cliLab:" + (box.dataset.lab || lab.title);
    const CTRL_Z = "^Z"; // Ctrl+Z を押したことを表す印（コマンドに ^ は使わないので区別できる）
    let saved = [];
    function save(entry) {
      saved.push(entry);
      if (saved.length > 500) saved = saved.slice(-500);
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (_) {}
    }
    function forget() {
      saved = [];
      try { localStorage.removeItem(KEY); } catch (_) {}
    }
    function restore() {
      let list = [];
      try { list = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (_) {}
      if (!Array.isArray(list) || !list.length) return;
      saved = list.slice();
      list.forEach((x) => {
        const [dev, cmd] = Array.isArray(x) ? x : [world.main, x]; // 以前の形（文字だけ）はメインの機器
        if (!world.devs[dev]) return;
        if (dev !== cur) switchTo(dev, true);
        if (cmd === CTRL_Z) ctrlZ("", true);
        else run(String(cmd), true);
      });
      print("! 前回の続きから再開した（やり直すときは「最初から」）", "lab-muted");
      refresh();
      scroll();
    }
    function ctrlZ(typed, replay) {
      if (!CONFIG_MODES.includes(st.mode)) return;
      if (!replay) save([cur, CTRL_Z]);
      echo(typed + "^Z");
      const logs = [];
      endConfig({ st, log: (m) => logs.push(m) });
      logs.forEach((m) => print(m, "lab-log"));
      refresh();
      scroll();
    }

    function ctxFor(line) {
      const tokens = tokenize(line);
      let mode = st.mode, offset = 0;
      if (CONFIG_MODES.includes(mode) && tokens.length && tokens[0].t.toLowerCase() === "do") {
        tokens.shift();
        mode = "priv";
        offset = 1;
      }
      return { tokens, mode, offset };
    }

    function run(raw, replay) {
      curSt = st;
      if (!replay) save([cur, raw]);
      echo(raw);
      // 「[no]: 」のような確認への答え
      if (st.pending) {
        const p = st.pending;
        st.pending = null;
        if (/^y(es)?$/i.test(raw.trim())) {
          p.fn();
          afterAll([]);
        }
        refresh();
        scroll();
        return;
      }
      const text = raw.trim();
      if (text) { hist.push(raw); }
      hi = hist.length;
      if (!text) { scroll(); return; }
      // ! で始まる行はコメント（設定を貼り付けたときに入っている）。IOS と同じく何もしない
      if (text.startsWith("!")) { refresh(); scroll(); return; }
      const { tokens, mode } = ctxFor(raw);
      const T = CMDS[st.dev];
      let r = matchCmd(tokens, T[mode] || []);
      // サブモードで通らないコマンドは、1つ上の設定モードで試す（IOS と同じ動き）
      if (r.error === "invalid" && ["if", "vlan", "rospf", "rbgp", "nacls", "nacle", "line", "vrfdef", "ipvrf", "vrfaf", "reigrp", "track", "cmap", "pmap", "pmapc", "cp", "sla", "slaecho", "applet"].includes(mode)) {
        // policy-map のクラスの中で打った class は、1つ上の policy-map のコマンドとして読む
        if (mode === "pmapc") { const r1 = matchCmd(tokens, T.pmap); if (r1.ok) { st.mode = "pmap"; st.ctx = st.ctx.pm; r = r1; } }
        if (!r.ok) { const r2 = matchCmd(tokens, T.config); if (r2.ok) { st.mode = "config"; st.ctx = null; r = r2; } }
      }
      if (r.error === "invalid" || r.error === "ambiguous") {
        if (r.error === "ambiguous") print('% Ambiguous command:  "' + text + '"');
        else {
          print(" ".repeat(prompt(st).length + tokens[r.at].off) + "^");
          print("% Invalid input detected at '^' marker.");
        }
        print("");
      } else if (r.error === "incomplete") {
        print("% Incomplete command.");
        print("");
      } else {
        const logs = [];
        r.cmd.run({ st, args: r.args, cmd: r.cmd, out: (lines) => lines.forEach((l) => print(l)), log: (m) => logs.push(m), confirm: (q, fn) => (st.pending = { q, fn }) });
        afterAll(logs);
      }
      refresh();
      scroll();
    }

    function help(raw) {
      curSt = st;
      echo(raw + "?");
      const partialMatch = raw.match(/(\S*)$/);
      const partial = /\s$/.test(raw) || !raw ? "" : partialMatch[1];
      const before = raw.slice(0, raw.length - partial.length);
      const { tokens, mode } = ctxFor(before);
      const w = walk(tokens, CMDS[st.dev][mode] || []);
      if (w.error) {
        if (w.error === "invalid") {
          print(" ".repeat(prompt(st).length + tokens[w.at].off) + "^");
          print("% Invalid input detected at '^' marker.");
        } else print('% Ambiguous command:  "' + raw.trim() + '"');
      } else {
        const opts = new Map();
        let cr = false;
        const inChannel = tokens.length && /^ch/i.test(tokens[0].t);
        w.alive.forEach((e) => {
          if (e.done) return;
          const pt = e.c.toks[e.k];
          if (!pt) { cr = true; return; }
          if (pt.kw) {
            if (pt.kw.startsWith(partial.toLowerCase())) opts.set(pt.kw, (inChannel && KW_CHANNEL[pt.kw]) || KW[pt.kw] || "");
          } else if (!partial) {
            opts.set(ARGS[pt.arg].help, ARGS[pt.arg].desc);
          }
        });
        if (w.consumedAll) cr = true;
        if (partial) {
          if (opts.size) print([...opts.keys()].sort().join("  "));
          else print("% Unrecognized command");
        } else {
          const rows = [...opts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
          if (cr) rows.push(["<cr>", ""]);
          const wdt = Math.max(0, ...rows.map((r) => r[0].length));
          rows.forEach(([k, d]) => print("  " + pad(k, wdt) + "  " + d));
          if (!rows.length) print("% Unrecognized command");
        }
      }
      print("");
      input.value = raw;
      scroll();
    }

    function complete() {
      curSt = st;
      const raw = input.value;
      const partial = /\s$/.test(raw) || !raw ? "" : raw.match(/(\S*)$/)[1];
      if (!partial) return;
      const before = raw.slice(0, raw.length - partial.length);
      const { tokens, mode } = ctxFor(before);
      const w = walk(tokens, CMDS[st.dev][mode] || []);
      if (w.error) return;
      const kws = new Set();
      let ifArg = false;
      w.alive.forEach((e) => {
        const pt = !e.done && e.c.toks[e.k];
        if (!pt) return;
        if (pt.kw && pt.kw.startsWith(partial.toLowerCase())) kws.add(pt.kw);
        if (pt.arg === "if" || pt.arg === "range") ifArg = true;
      });
      if (kws.size === 1) input.value = before + [...kws][0] + " ";
      else if (!kws.size && ifArg && /^[a-z-]+$/i.test(partial)) {
        const T = ifType(partial);
        if (T) input.value = before + T.long;
      }
    }

    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") { e.preventDefault(); const v = input.value; input.value = ""; run(v); }
      else if (e.key === "Tab") { e.preventDefault(); complete(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); if (hi > 0) { hi--; input.value = hist[hi]; } }
      else if (e.key === "ArrowDown") { e.preventDefault(); if (hi < hist.length) { hi++; input.value = hist[hi] || ""; } }
      else if (e.key.toLowerCase() === "z" && e.ctrlKey) {
        e.preventDefault();
        if (CONFIG_MODES.includes(st.mode)) {
          ctrlZ(input.value);
          input.value = "";
        }
      }
    });
    // 複数行を貼り付けたら、1行ずつ打って Enter を押したのと同じように実行する（最後の行に改行がなければ入力欄に残す）
    function pasteText(text) {
      const lines = (input.value + text).replace(/\r\n?/g, "\n").split("\n");
      const last = lines.pop();
      lines.forEach((l) => run(l));
      input.value = last;
      input.focus({ preventScroll: true });
    }
    input.addEventListener("paste", (e) => {
      const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
      if (!/[\r\n]/.test(text)) return;
      e.preventDefault();
      pasteText(text);
    });
    // 黒い画面を右クリックしたら貼り付ける（Tera Term や PuTTY と同じ）。文字を選んでいるときは、コピーできるようにふだんのメニューを出す
    screen.addEventListener("contextmenu", (e) => {
      if (String(window.getSelection())) return;
      e.preventDefault();
      if (!navigator.clipboard || !navigator.clipboard.readText) { print("! このブラウザでは右クリックで貼り付けられない。Ctrl+V で貼り付ける", "lab-muted"); scroll(); input.focus({ preventScroll: true }); return; }
      navigator.clipboard.readText().then(
        (text) => { if (text) pasteText(text); else input.focus({ preventScroll: true }); scroll(); },
        () => { print("! クリップボードを読めなかった（ブラウザで許可されていない）。Ctrl+V で貼り付ける", "lab-muted"); scroll(); input.focus({ preventScroll: true }); }
      );
    });
    // ? は Enter を待たずに候補を出す（スマホのキーボードでも動くよう、入力された文字で見る）
    input.addEventListener("input", () => {
      const v = input.value;
      const i = v.indexOf("?");
      if (i >= 0) help(v.slice(0, i));
    });
    screen.addEventListener("click", () => {
      if (!String(window.getSelection())) input.focus({ preventScroll: true });
    });

    bCheck.addEventListener("click", () => {
      const rows = lab.checks.map(([label, fn]) => {
        let ok = false;
        try { syncWorld(world); ok = !!fn(world.devs[world.main]); } catch (_) { ok = false; }
        return { label, ok };
      });
      const all = rows.every((r) => r.ok);
      result.innerHTML =
        '<p class="lab-sum ' + (all ? "ok" : "ng") + '">' + (all ? "すべてできています" : "まだできていないところがあります") + "</p><ul>" +
        rows.map((r) => '<li class="' + (r.ok ? "ok" : "ng") + '">' + esc(r.label) + "</li>").join("") + "</ul>";
      result.hidden = false;
    });
    bHint.addEventListener("click", () => {
      hint.hidden = !hint.hidden;
      bHint.classList.toggle("on", !hint.hidden);
    });
    bAns.addEventListener("click", () => {
      answer.hidden = !answer.hidden;
      bAns.classList.toggle("on", !answer.hidden);
    });
    bReset.addEventListener("click", () => { forget(); hist = []; hi = 0; reset(); input.focus({ preventScroll: true }); });

    // 大きく表示: いまのページの上に、左に課題・右に大きな端末の窓を重ねて出す（後ろは暗くする）
    let holder = null, backdrop = null;
    function setFull(on) {
      if (on === box.classList.contains("lab-full")) return;
      if (on) {
        holder = el("div", "lab-holder");
        holder.style.height = box.offsetHeight + "px";
        box.before(holder);
        loadSize();
        box.classList.add("lab-full");
        backdrop = el("div", "lab-backdrop");
        backdrop.addEventListener("click", () => setFull(false));
        document.body.appendChild(backdrop);
        document.documentElement.classList.add("lab-open");
        document.addEventListener("keydown", onEsc);
        openEsc = onEsc;
      } else {
        box.classList.remove("lab-full");
        document.documentElement.classList.remove("lab-open");
        document.removeEventListener("keydown", onEsc);
        openEsc = null;
        if (holder) { holder.remove(); holder = null; }
        if (backdrop) { backdrop.remove(); backdrop = null; }
        term.scrollIntoView({ block: "nearest" });
      }
      bMax.textContent = on ? "閉じる（Esc）" : "大きく表示";
      scroll();
      input.focus({ preventScroll: true });
    }
    // ---- 仕切り: ドラッグ・矢印キーで比率を変え、ブラウザに覚えておく
    const narrow = () => window.matchMedia("(max-width: 720px)").matches;
    const SIZE_KEY = { w: "cliLabSideW", h: "cliLabSideH" };
    function loadSize() {
      split.setAttribute("aria-orientation", narrow() ? "horizontal" : "vertical");
      ["w", "h"].forEach((d) => {
        let v = null;
        try { v = localStorage.getItem(SIZE_KEY[d]); } catch (_) {}
        if (v) box.style.setProperty("--side-" + d, v + "px");
        else box.style.removeProperty("--side-" + d);
      });
    }
    function setSize(px, save) {
      const n = narrow(), d = n ? "h" : "w";
      // px は画面の座標。窓の端からの長さに直す
      const r = box.getBoundingClientRect();
      const size = n ? px - r.top : px - r.left;
      const max = n ? r.height - 140 : r.width - 328;
      const v = Math.round(Math.max(n ? 100 : 240, Math.min(max, size)));
      box.style.setProperty("--side-" + d, v + "px");
      if (save) { try { localStorage.setItem(SIZE_KEY[d], v); } catch (_) {} }
      scroll();
    }

    split.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
      split.classList.add("drag");
      const move = (ev) => setSize(narrow() ? ev.clientY : ev.clientX, false);
      const up = (ev) => {
        split.releasePointerCapture(ev.pointerId);
        split.classList.remove("drag");
        split.removeEventListener("pointermove", move);
        split.removeEventListener("pointerup", up);
        split.removeEventListener("pointercancel", up);
        setSize(narrow() ? ev.clientY : ev.clientX, true);
      };
      split.addEventListener("pointermove", move);
      split.addEventListener("pointerup", up);
      split.addEventListener("pointercancel", up);
    });
    split.addEventListener("dblclick", () => {
      const d = narrow() ? "h" : "w";
      try { localStorage.removeItem(SIZE_KEY[d]); } catch (_) {}
      box.style.removeProperty("--side-" + d);
    });
    split.addEventListener("keydown", (e) => {
      const n = narrow();
      const step = (n ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"]).indexOf(e.key);
      if (step < 0) return;
      e.preventDefault();
      const r = side.getBoundingClientRect();
      setSize((n ? r.bottom : r.right) + (step ? 40 : -40), true);
    });

    function onEsc(e) { if (e.key === "Escape") { e.preventDefault(); setFull(false); } }
    bMax.addEventListener("click", (e) => { e.stopPropagation(); setFull(!box.classList.contains("lab-full")); });

    reset();
    restore();
  }

  window.DocCliLab = {
    init(root) {
      // 大きく表示したままページを移ったときの、暗い背景とスクロールの固定を片付ける
      document.querySelectorAll(".lab-backdrop").forEach((e) => e.remove());
      document.documentElement.classList.remove("lab-open");
      if (openEsc) { document.removeEventListener("keydown", openEsc); openEsc = null; }
      root.querySelectorAll("div.cli-lab[data-lab]").forEach((box) => {
        if (box.dataset.ready) return;
        const lab = LABS[box.dataset.lab];
        if (!lab) { box.textContent = "演習「" + box.dataset.lab + "」は見つかりません"; return; }
        box.dataset.ready = "1";
        build(box, lab);
      });
    },
    // 試験用（ブラウザのコンソールから動きを確かめる）
    _test: { flowResults, newWorld, syncWorld, LABS, newState, matchCmd, tokenize, CMDS, rib, ospfAdj, bgpPeers, hsrpGroups, natTranslations },
  };
})();
