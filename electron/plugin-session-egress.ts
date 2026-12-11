// WebRTC 的 STUN/TURN 與 WebTransport 不經過 webRequest：關掉非 proxy 的 UDP，再把其餘連線導向永遠連不上的 proxy；<-loopback> 取消 loopback 直連例外。
// 插件只透過 agent-pets:// 自訂協定載入檔案，這條路不走 proxy，所以不受影響。
export const PLUGIN_NO_EGRESS_PROXY = Object.freeze({
  mode: 'fixed_servers',
  proxyRules: 'http://127.0.0.1:1',
  proxyBypassRules: '<-loopback>',
} as const)

export const PLUGIN_WEBRTC_IP_HANDLING_POLICY = 'disable_non_proxied_udp'
