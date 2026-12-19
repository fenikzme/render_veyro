// Veyro's server-side gateway proxies YouTube Data API requests only.
// It is not a device-wide VPN or a video-stream relay.
export function routingStatus(){return{available:true,mode:'server-side-api-proxy',message:'Veyro использует серверный шлюз только для запросов YouTube Data API. Встроенный видеоплеер и системный трафик устройства идут напрямую.'};}