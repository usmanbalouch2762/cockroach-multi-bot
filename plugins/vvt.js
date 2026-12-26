/**
 * Cockroach Multi Bot — view-once text (owner-only, per session)
 * .vvt <text>            — isi chat mein view-once text
 * .vvt <text> <number>   — us number par view-once text (country code ke sath)
 * .viewoncetext          — alias
 */
const { proto, generateWAMessageFromContent } = require('@whiskeysockets/baileys');
const { isOwnerSender } = require('../lib/ownercheck');

module.exports = {
    name: 'vvt',
    aliases: ['viewoncetext'],
    description: 'View-once text bhejo (owner only)',
    tags: ['owner'],

    async execute(sock, m, args) {
        if (!isOwnerSender(sock, m)) return; // sirf session owner / global owner
        let text = args.join(' ').trim();
        let target = m.from;
        const cut = text.lastIndexOf(' ');
        if (cut > 0) {
            const last = text.slice(cut + 1).trim();
            if (/^[0-9]{8,15}$/.test(last)) {
                target = last + '@s.whatsapp.net';
                text = text.slice(0, cut).trim();
            } else if (/^[0-9]+@(s\.whatsapp\.net|g\.us|newsletter)$/.test(last)) {
                target = last;
                text = text.slice(0, cut).trim();
            }
        }
        if (!text) return m.reply('Usage: .vvt text number');
        if (text.length > 4096) return m.reply('Text bohat lamba hai (max 4096).');

        const payload = proto.Message.fromObject({
            extendedTextMessage: { text, viewOnce: true, contextInfo: { mentionedJid: [] } }
        });
        const msg = generateWAMessageFromContent(target, payload, { userJid: sock.user.id });
        await sock.relayMessage(target, msg.message, { messageId: msg.key.id });
        if (target !== m.from) return m.reply('View once text sent.');
    }
};
