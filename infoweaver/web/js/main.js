// 頁面內有 export JSON 時使用內嵌資料，否則連到即時 API。
import { startApp } from './app.js';
import { createEmbeddedData, createLiveData } from './data.js';

const embedded = document.getElementById('iw-export');
const data = embedded ? createEmbeddedData(JSON.parse(embedded.textContent)) : createLiveData();

startApp(document.getElementById('app'), data);
