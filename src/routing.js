// Veyro routes metadata through its own API gateway and tries alternative public stream providers.
export function routingStatus(){return{available:true,mode:'multi-source-player',message:'Метаданные YouTube идут через серверный шлюз Veyro. Плеер по очереди проверяет Invidious и Piped, затем использует YouTube как резервный вариант.'};}
