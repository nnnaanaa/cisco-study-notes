// ここに .md ファイルを追加すると、左のナビゲーションに表示されます。
// ビルドや GitHub への push は不要（このファイルを保存するだけで反映されます）。
//
// 書き方は2通り:
//   1. 文字列: このサイトと同じ場所に置いたローカルの .md ファイル
//        "ccnp/encor/00-overview.html"
//   2. オブジェクト { path, title, summary }: ナビに出す短い名前と一行説明を付けるとき
//        { path: "ccnp/encor/00-overview.html", title: "全体像", summary: "6分野とシートの地図" }
//
// 並び順はこのファイルに書いた順になる。先頭の資料がトップページになる。
const doc = (path, title, summary) => ({ path, title, summary });

// ナビゲーションに表示するフォルダ名（未指定のフォルダはそのままの名前で表示される）
window.DOC_FOLDER_LABELS = {
  ccnp: "CCNP",
  encor: "ENCOR",
};

window.DOC_FILES = [
  doc("ccnp/encor/00-overview.html", "ENCOR 全体像", "6分野とシートの地図、進め方、Cisco 独自の技術"),
  doc("ccnp/encor/01-l2.html", "L2", "トランク・DTP、EtherChannel、Rapid PVST+・MST と保護機能"),
  doc("ccnp/encor/02-l3.html", "L3", "経路の選び方、OSPF、EIGRP との比較、eBGP"),
  doc("ccnp/encor/03-ip-services.html", "IP サービス", "HSRP・VRRP、NAT・PAT、NTP・PTP、マルチキャスト、QoS"),
  doc("ccnp/encor/04-security.html", "セキュリティ", "SSH・AAA、標準 ACL・拡張 ACL、CoPP、無線、設計"),
  doc("ccnp/encor/05-virtualization.html", "仮想化", "仮想マシン・コンテナ、VRF、GRE・IPsec、LISP、VXLAN"),
  doc("ccnp/encor/06-assurance.html", "ネットワーク保証", "syslog・SNMPv3、NetFlow、SPAN・RSPAN・ERSPAN、IP SLA"),
  doc("ccnp/encor/07-automation.html", "自動化", "JSON・Python、YANG・NETCONF・RESTCONF、REST API、EEM、Ansible"),
  doc("ccnp/encor/08-architecture.html", "アーキテクチャ", "3層・スパインリーフ、SSO・NSF、CEF・TCAM、SD-WAN、SD-Access"),
  doc("ccnp/encor/09-wireless.html", "無線", "dBm・RSSI・SNR、AP のモード、CAPWAP と WLC への参加、ローミング、展開モデル"),
];
