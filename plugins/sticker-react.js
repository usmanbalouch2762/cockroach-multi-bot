/**
 * Cockroach Multi Bot — sticker reactions (owner-only, per session)
 * .setsticker   (sticker ko reply karo)  — sticker save
 * .liststickers                          — saved stickers list
 * .delsticker [number]                   — sticker delete (default: akhri)
 * .stickreact [qty]                      — message ko reply karke sticker reactions
 * .stickreact <channel-post-link> [qty]  — channel post par sticker reactions
 * Har session (number) ke stickers alag file mein: sessions/<number>/sticker-reactions.json
 */
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const {
    downloadMediaMessage,
    generateWAMessageContent,
    generateWAMessageFromContent,
    jidNormalizedUser
} = require('@whiskeysockets/baileys');
const { isOwnerSender } = require('../lib/ownercheck');

const MAX_STICKERS = 50;
const MAX_QTY = 10; // spam rokne ke liye cap (owner-only phir bhi)
const silentLogger = { level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return this; } };

function sessionNumber(sock) {
    return String(sock.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');
}

function storeFile(sock) {
    const num = sessionNumber(sock);
    if (!num) return null;
    return path.join(__dirname, '..', 'sessions', num, 'sticker-reactions.json');
}

function loadStickers(sock) {
    try {
        const data = JSON.parse(fs.readFileSync(storeFile(sock), 'utf8'));
        return Array.isArray(data) ? data : [];
    } catch { return []; }
}

function saveStickers(sock, stickers) {
    const file = storeFile(sock);
    if (!file) throw new Error('session number nahi mila');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(stickers), 'utf8');
    fs.renameSync(tmp, file);
}

function commandOf(m) {
    const prefix = global.BOT_PREFIX || '.';
    return (m.body || '').slice(prefix.length).trim().split(/\s+/)[0].toLowerCase();
}

module.exports = {
    name: 'setsticker',
    aliases: ['liststickers', 'delsticker', 'stickreact'],
    description: 'Sticker reactions save/send (owner only)',
    tags: ['owner'],

    async execute(sock, m, args) {
        if (!isOwnerSender(sock, m)) return; // sirf session owner / global owner
        const cmd = commandOf(m);
        const from = m.from;
        let stickers = loadStickers(sock);

        if (cmd === 'liststickers') {
            if (!stickers.length) return m.reply('No stickers saved. Kisi sticker ko reply karke .setsticker karo.');
            let txt = 'Saved stickers: ' + stickers.length + '\n\n';
            stickers.forEach((s, i) => {
                txt += (i + 1) + '. ' + s.id + ' ' + (s.isAnimated ? 'animated' : 'static') + '\n';
            });
            return m.reply(txt.trim());
        }

        if (cmd === 'delsticker') {
            if (!stickers.length) return m.reply('No stickers saved.');
            const idx = parseInt(args[0], 10);
            if (Number.isInteger(idx) && idx >= 1 && idx <= stickers.length) {
                stickers.splice(idx - 1, 1);
            } else {
                stickers.pop();
            }
            saveStickers(sock, stickers);
            return m.reply('Deleted. Remaining: ' + stickers.length);
        }

        if (cmd === 'setsticker') {
            const inner = m.quoted?.innerMessage || m.quoted?.message;
            const stickerMsg = inner?.stickerMessage;
            if (!stickerMsg) return m.reply('Reply to a sticker with .setsticker');
            let buf = null;
            try { buf = await m.quoted.download(); } catch {}
            if (!buf?.length) {
                try {
                    buf = await downloadMediaMessage(
                        { key: { remoteJid: from, id: m.quoted.stanzaId, participant: m.quoted.participant },
                          message: inner },
                        'buffer', {},
                        { logger: silentLogger,
                          reuploadRequest: msg => (sock.updateMediaMessage ? sock.updateMediaMessage(msg) : undefined) }
                    );
                } catch {}
            }
            if (!buf?.length) return m.reply('Sticker download failed.');
            if (buf.length > 2 * 1024 * 1024) return m.reply('Sticker bohat bara hai (max 2MB).');
            const b64 = buf.toString('base64');
            if (stickers.some(s => s.buffer === b64)) return m.reply('Already saved.');
            stickers.push({
                id: crypto.randomBytes(6).toString('hex'),
                buffer: b64,
                isAnimated: !!stickerMsg.isAnimated,
                savedAt: Date.now()
            });
            if (stickers.length > MAX_STICKERS) stickers.shift();
            saveStickers(sock, stickers);
            return m.reply('Sticker saved. Total: ' + stickers.length);
        }

        // .stickreact
        if (!stickers.length) return m.reply('No saved stickers. Use .setsticker first.');
        let target = from, parent = null, qty = 1;
        const argText = args.join(' ');
        const link = argText.match(/whatsapp\.com\/channel\/([^/\s]+)\/(\d+)/);
        if (link) {
            target = link[1] + '@newsletter';
            parent = { remoteJid: target, fromMe: false, id: link[2] };
            qty = parseInt(argText.replace(link[0], '').trim(), 10) || 1;
        } else {
            qty = parseInt(args[0], 10) || 1;
            const ctx = m.quoted;
            if (!ctx?.stanzaId) return m.reply('Reply to a message with .stickreact 5');
            parent = {
                remoteJid: from,
                fromMe: m.isGroup
                    ? jidNormalizedUser(ctx.participant || '') === jidNormalizedUser(sock.user.id)
                    : false,
                id: ctx.stanzaId
            };
            if (ctx.participant) parent.participant = ctx.participant;
        }
        qty = Math.max(1, Math.min(qty, MAX_QTY));

        let done = 0;
        for (let i = 0; i < qty; i++) {
            const s = stickers[i % stickers.length];
            const content = await generateWAMessageContent(
                { sticker: Buffer.from(s.buffer, 'base64') },
                { upload: sock.waUploadToServer }
            );
            content.messageContextInfo = {
                messageAssociation: { associationType: 11, parentMessageKey: parent }
            };
            const msg = generateWAMessageFromContent(target, content, { userJid: sock.user.id });
            await sock.relayMessage(target, msg.message, { messageId: msg.key.id });
            done++;
            if (i < qty - 1) await new Promise(r => setTimeout(r, 1000));
        }
        return m.reply('Sticker reaction sent: ' + done);
    }
};
