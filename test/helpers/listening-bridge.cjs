// 单测用系统分配的端口起真实桥接，等实际开始监听再把端口送回父进程。
const { Server } = require("node:http");
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  this.once("listening", () => process.send(this.address().port));
  return listen.apply(this, args);
};
require("../../server.js");
