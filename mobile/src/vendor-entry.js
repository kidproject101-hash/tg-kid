const { Buffer } = require('buffer');
const processShim = require('process/browser');

if (typeof globalThis !== 'undefined') {
  if (!globalThis.Buffer) globalThis.Buffer = Buffer;
  if (!globalThis.process) globalThis.process = processShim;
  if (!globalThis.global) globalThis.global = globalThis;
}

const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage, Raw } = require('telegram/events');
const { getPeerId } = require('telegram/Utils');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');
const bigInt = require('big-integer');
const QRCode = require('qrcode');

window.TGVendor = {
  Buffer,
  TelegramClient,
  Api,
  StringSession,
  NewMessage,
  Raw,
  getPeerId,
  CustomFile,
  computeCheck,
  bigInt,
  QRCode,
};
