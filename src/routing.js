// Veyro routes compatible video streams through its Render-hosted media gateway.
export function routingStatus(){return{available:true,mode:'render-media-gateway',message:'Видеопотоки запрашиваются сервером Render и передаются браузеру через /api/stream. Если OUTBOUND_PROXY_URL настроен, исходящий запрос Render проходит через него.'};}
