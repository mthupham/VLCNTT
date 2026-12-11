const http = require('http');
const express = require('express');
const RED = require('node-red');

const app = express();
const server = http.createServer(app);

const settings = {
    httpAdminRoot: "/red",       // Đường dẫn trang chỉnh sửa flow
    httpNodeRoot: "/",           // Giữ nguyên đường dẫn gốc cho /api/login, /api/state...
    userDir: __dirname,          // Load flows.json from this backend directory
    flowFile: "flows.json",
    httpNodeCors: {
        origin: "*",             // Cho phép web trên Vercel gọi API sang
        methods: "GET,PUT,POST,DELETE,OPTIONS"
    },
    functionGlobalContext: {}
};

RED.init(server, settings);

app.use(settings.httpAdminRoot, RED.httpAdmin);
app.use(settings.httpNodeRoot, RED.httpNode);

const PORT = process.env.PORT || 8000;
server.listen(PORT, () => {
    console.log(`AeroSense Backend running on port ${PORT}`);
});

RED.start();