import { Canvas, SKRSContext2D } from '@napi-rs/canvas';

import { Attachment, Message } from 'discord.js';
import { Buffer } from 'node:buffer';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import axios from 'axios';
import { AttachmentBuilder, MessageContextMenuCommandInteraction, ModalSubmitInteraction } from 'discord.js';

import { fillWithEmoji } from './fillWithEmoji';
import { isNullOrUndefined, isNullOrWhitespace } from './string';

export const mainTextSize = 52;
export const secondaryTextSize = 42;
export const globalMargin = 25;

const quoteWidth = 1000;

/**
 * Цитировать сообщение.
 * @param initiator
 * @param background
 * @private
 */
export async function quoteMessage(
  initiator: QuoteInitiator,
  background?: Attachment,
  options: QuoteOptions = {}
) {
  // Получаем полную информацию о сообщении.
  const inlineTarget =
    initiator instanceof MessageContextMenuCommandInteraction
      ? initiator.targetMessage
      : initiator instanceof Message
        ? await initiator.fetchReference()
        : null;
  const targetMessage = options.targetMessage ?? inlineTarget;
  // Если таковой нет, то кидаем ошибку.
  if (!targetMessage) return replyWithText(initiator, 'Нет сообщения для цитирования.');
  // Если сообщение не содержит текст - кидаем ошибку.
  if (isNullOrWhitespace(targetMessage.content))
    return replyWithText(initiator, 'В сообщении нет текста.');

  // Создаем канвас для отрисовки
  const textCanvas = createCanvas(quoteWidth, 500);
  const textCtx = textCanvas.getContext('2d');

  // Получаем полные данные человека, который отправил цитируемое сообщение.
  const author = targetMessage.author;
  const member = options.serverIdentity === false ? null : targetMessage.member;
  const name = member?.displayName ?? author.username;

  let content = targetMessage.content.trim();
  for (const [id, user] of targetMessage.mentions.users) {
    const member = targetMessage.guild?.members.cache.get(id);
    const toReplace = member ? `@${member.displayName}` : `@${user.username}`;
    content = content.replaceAll(`<@${id}>`, toReplace).replaceAll(`<@!${id}>`, toReplace);
  }

  const text = `«${content}».`;
  const lines = text
    .split('\n')
    .map(row => getLines(textCtx, row, 880, `${mainTextSize}px Google Sans Italic`))
    .flat();

  const width = quoteWidth;
  const height = 155 + calcHeight(lines) + 270;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Фон
  ctx.textBaseline = 'top';

  const backgroundImage = await decodeBackground(background);

  if (!isNullOrUndefined(backgroundImage)) {
    ctx.drawImage(backgroundImage, 0, 0, width, height);
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = `rgb(0, 0, 0)`;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = `rgb(0, 0, 0)`;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = `${mainTextSize}px Google Sans Regular`;
  ctx.fillText('Цитаты великих людей', 215, 35 + globalMargin);

  ctx.font = `${mainTextSize}px "Google Sans Italic"`;
  for (let i = 0; i < lines.length; i++) {
    const y = 155 + i * mainTextSize + i * 23;
    const line = lines[i];
    await fillWithEmoji(ctx, line.length > 0 ? line : ' ', 60, y + globalMargin);
  }

  ctx.font = `${secondaryTextSize}px Google Sans Regular`;
  ctx.fillText('©', 250, height - 180 + globalMargin);
  ctx.font = applyText(canvas, name);
  ctx.fillText(name, 280, height - 180 + globalMargin);

  const avatarUrl = member
    ? member.displayAvatarURL({ extension: 'jpg' })
    : author.displayAvatarURL({ extension: 'jpg' });
  const avatar = await loadImage(avatarUrl);
  const radius = 75;
  const avatarY = height - 210;
  ctx.beginPath();
  ctx.arc(135, avatarY + radius, radius, 0, Math.PI * 2, true);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(avatar, 60, avatarY, 150, 150);
  const attachment = new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'quote.png' });
  if (initiator instanceof ModalSubmitInteraction) {
    await initiator.editReply({ files: [attachment] });
  } else if (initiator instanceof MessageContextMenuCommandInteraction) {
    await initiator.followUp({
      files: [attachment],
    });
  } else {
    await initiator.reply({
      files: [attachment],
    });
  }
}

/**
 * Применить текст.
 * @param canvas
 * @param text
 * @param font
 * @param fontSize
 * @private
 */
function applyText(
  canvas: Canvas,
  text: string,
  font = 'Google Sans Regular',
  fontSize = mainTextSize - 2
) {
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';

  do {
    // Assign the font to the context and decrement it, so it can be measured again
    ctx.font = `${(fontSize -= 2)}px ${font}`;
    // Compare pixel width of the text to the canvas minus the approximate avatar size
  } while (ctx.measureText(text).width > canvas.width - 300);

  // Return the result to use in the actual canvas
  return ctx.font;
}

/**
 * Получить линии.
 */
function getLines(ctx: SKRSContext2D, text: string, maxWidth: number, font: string) {
  const words = text.split(' ');
  const lines = [];
  let currentLine = words[0];

  const tempFont = ctx.font;
  ctx.font = font;

  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    const toMeasure = `${currentLine} ${word}`;
    const width = ctx.measureText(toMeasure.replaceAll(/<?(a:|:)\w*:(\d*)>/gi, 'EM')).width;
    if (width < maxWidth) {
      currentLine += ` ${word}`;
    } else {
      lines.push(currentLine);
      currentLine = word;
    }
  }
  lines.push(currentLine);
  ctx.font = tempFont;

  return lines;
}

/**
 * Посчитать высоты линии.
 * @param lines
 */
type QuoteInitiator = MessageContextMenuCommandInteraction | Message | ModalSubmitInteraction;

/** необязательные параметры: путь через модалку задаёт сообщение и стиль явно */
export interface QuoteOptions {
  targetMessage?: Message;
  /** false - глобальные имя и аватар автора вместо серверных */
  serverIdentity?: boolean;
}

/** фон необязателен: видео, битый файл или слишком большой файл просто игнорируются */
async function decodeBackground(
  background?: Attachment
): Promise<Awaited<ReturnType<typeof loadImage>> | undefined> {
  if (isNullOrUndefined(background)) return undefined;

  const contentType = background.contentType ?? '';
  // явный не-образ отсекаем сразу, неизвестный тип пробуем декодировать
  if (contentType !== '' && !contentType.startsWith('image/')) return undefined;

  try {
    const response = await axios.get(background.url, {
      responseType: 'arraybuffer',
      timeout: 10_000,
      maxContentLength: 10 * 1024 * 1024,
    });

    return await loadImage(Buffer.from(response.data));
  } catch {
    return undefined;
  }
}

/** отвечает на ошибку в зависимости от того, откуда пришёл вызов */
function replyWithText(initiator: QuoteInitiator, text: string) {
  if (initiator instanceof ModalSubmitInteraction) return initiator.editReply({ content: text });

  return initiator.reply(text);
}

function calcHeight(lines: string | any[]) {
  return lines.length * 52 + lines.length * 23;
}
