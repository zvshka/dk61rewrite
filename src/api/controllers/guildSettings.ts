import { BodyParams, Controller, Get, PathParams, Patch, UseBefore } from '@tsed/common';
import { BadRequest, NotFound } from '@tsed/exceptions';
import { ChannelType, Guild } from 'discord.js';
import { Client } from 'discordx';

import { BotOnline, DevAuthenticated } from '@/api/middlewares';
import { Database } from '@/services';
import { BaseController } from '@/utils/classes';
import { createLazyResolver } from '@/utils/functions';

/** Discord snowflake: 17-20 цифр. */
const SNOWFLAKE_REGEX = /^\d{17,20}$/;

/** Каналы, которые можно выбрать как «звёздный» и как канал предложений. */
const TEXT_LIKE_CHANNELS = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
];

/** Каналы, которые можно выбрать как хаб временных голосовых комнат. */
const VOICE_LIKE_CHANNELS = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];

type NullableString = string | null;

@Controller('/bot/guilds/:id')
@UseBefore(BotOnline, DevAuthenticated)
export class GuildSettingsController extends BaseController {
  private readonly client = createLazyResolver<Client>(Client);
  private readonly db = createLazyResolver<Database>(Database);

  /**
   * Текущие настройки гильдии. Если строки в БД ещё нет — отдаём значения по умолчанию
   * из схемы Prisma, не создавая запись (запись появится при первом сохранении).
   */
  @Get('/settings')
  async getSettings(@PathParams('id') id: string) {
    this.assertSnowflake(id, 'guild id');

    const client = await this.client.resolve();
    const guild = await client.guilds.fetch(id).catch(() => null);
    if (!guild) throw new NotFound('Guild not found');

    const db = await this.db.resolve();
    const settings = await db.prisma.guild.findUnique({ where: { id } });

    return {
      guild: this.toGuildInfo(guild),
      settings: settings ?? {
        id,
        prefix: '.',
        quotesPrefix: '\\',
        starboardEmoji: '⭐',
        starboardChannel: null,
        starboardCount: 3,
        proposalChannel: null,
        voiceHubChannel: null,
        voiceCategory: null,
        voiceNameTemplate: null,
        voiceDefaultLimit: null,
      },
    };
  }

  /**
   * Частичное обновление настроек. Принимаются только известные поля,
   * остальные молча игнорируются, чтобы дашборд не мог записать в БД что угодно.
   */
  @Patch('/settings')
  async updateSettings(@PathParams('id') id: string, @BodyParams() rawBody: unknown) {
    this.assertSnowflake(id, 'guild id');
    const body = this.parseBody(rawBody);

    const client = await this.client.resolve();
    const guild = await client.guilds.fetch(id).catch(() => null);
    if (!guild) throw new NotFound('Guild not found');

    const channels = await this.fetchChannelsIfNeeded(guild, body);
    const data: Record<string, unknown> = {};

    if ('prefix' in body) data.prefix = this.parsePrefix(body.prefix, 'prefix', 5);
    if ('quotesPrefix' in body) {
      const value = this.parsePrefix(body.quotesPrefix, 'quotesPrefix', 5);
      if (value === null) throw new BadRequest('quotesPrefix cannot be empty');
      data.quotesPrefix = value;
    }
    if ('starboardEmoji' in body) {
      data.starboardEmoji = this.parseNullableString(body.starboardEmoji, 'starboardEmoji', 100);
    }
    if ('starboardChannel' in body) {
      data.starboardChannel = this.parseChannelId(
        body.starboardChannel,
        'starboardChannel',
        channels,
        TEXT_LIKE_CHANNELS
      );
    }
    if ('starboardCount' in body) {
      data.starboardCount = this.parseInteger(body.starboardCount, 'starboardCount', 1, 1000);
    }
    if ('proposalChannel' in body) {
      data.proposalChannel = this.parseChannelId(
        body.proposalChannel,
        'proposalChannel',
        channels,
        TEXT_LIKE_CHANNELS
      );
    }
    if ('voiceHubChannel' in body) {
      data.voiceHubChannel = this.parseChannelId(
        body.voiceHubChannel,
        'voiceHubChannel',
        channels,
        VOICE_LIKE_CHANNELS
      );
    }
    if ('voiceCategory' in body) {
      data.voiceCategory = this.parseChannelId(body.voiceCategory, 'voiceCategory', channels, [
        ChannelType.GuildCategory,
      ]);
    }
    if ('voiceNameTemplate' in body) {
      data.voiceNameTemplate = this.parseNullableString(
        body.voiceNameTemplate,
        'voiceNameTemplate',
        100
      );
    }
    if ('voiceDefaultLimit' in body) {
      data.voiceDefaultLimit =
        body.voiceDefaultLimit === null
          ? null
          : this.parseInteger(body.voiceDefaultLimit, 'voiceDefaultLimit', 0, 99);
    }

    if (Object.keys(data).length === 0) throw new BadRequest('No known fields to update');

    const db = await this.db.resolve();
    const settings = await db.prisma.guild.upsert({
      where: { id },
      create: { id, ...data },
      update: data,
    });

    return { guild: this.toGuildInfo(guild), settings };
  }

  /** Каналы гильдии, сгруппированные для выпадающих списков в дашборде. */
  @Get('/channels')
  async channels(@PathParams('id') id: string) {
    this.assertSnowflake(id, 'guild id');

    const client = await this.client.resolve();
    const guild = await client.guilds.fetch(id).catch(() => null);
    if (!guild) throw new NotFound('Guild not found');

    const all = await guild.channels.fetch();
    const sort = (a: { position: number }, b: { position: number }) => a.position - b.position;
    const map = (channel: { id: string; name: string; position: number; parentId: string | null }) => ({
      id: channel.id,
      name: channel.name,
      parentId: channel.parentId,
      position: channel.position,
    });

    const items = [...all.values()].filter(channel => channel !== null);

    return {
      text: items
        .filter(channel => TEXT_LIKE_CHANNELS.includes(channel.type))
        .sort(sort)
        .map(map),
      voice: items
        .filter(channel => VOICE_LIKE_CHANNELS.includes(channel.type))
        .sort(sort)
        .map(map),
      categories: items
        .filter(channel => channel.type === ChannelType.GuildCategory)
        .sort(sort)
        .map(map),
    };
  }

  private toGuildInfo(guild: Guild) {
    return {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL(),
      memberCount: guild.memberCount,
    };
  }

  private assertSnowflake(value: string, field: string): void {
    if (!SNOWFLAKE_REGEX.test(value)) throw new BadRequest(`Invalid ${field}`);
  }

  /** Тело запроса приходит из JSON и может быть чем угодно — проверяем в рантайме. */
  private parseBody(value: unknown): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new BadRequest('Body must be an object');
    }

    return value as Record<string, unknown>;
  }

  private parseNullableString(value: unknown, field: string, maxLength: number): NullableString {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw new BadRequest(`${field} must be a string`);
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > maxLength) {
      throw new BadRequest(`${field} must be shorter than ${maxLength} characters`);
    }
    return trimmed;
  }

  private parsePrefix(value: unknown, field: string, maxLength: number): NullableString {
    const parsed = this.parseNullableString(value, field, maxLength);
    if (parsed !== null && /\s/.test(parsed)) throw new BadRequest(`${field} cannot contain spaces`);
    return parsed;
  }

  private parseInteger(value: unknown, field: string, min: number, max: number): number {
    const parsed = typeof value === 'string' ? Number(value) : value;
    if (typeof parsed !== 'number' || !Number.isInteger(parsed)) {
      throw new BadRequest(`${field} must be an integer`);
    }
    if (parsed < min || parsed > max) {
      throw new BadRequest(`${field} must be between ${min} and ${max}`);
    }
    return parsed;
  }

  /** Уменьшаем число обращений к Discord: тянем список каналов только если он нужен. */
  private async fetchChannelsIfNeeded(guild: Guild, body: Record<string, unknown>) {
    const channelFields = ['starboardChannel', 'proposalChannel', 'voiceHubChannel', 'voiceCategory'];
    const needsChannels = channelFields.some(
      field => field in body && body[field] !== null && body[field] !== undefined
    );
    if (!needsChannels) return null;

    return guild.channels.fetch();
  }

  private parseChannelId(
    value: unknown,
    field: string,
    channels: Awaited<ReturnType<Guild['channels']['fetch']>> | null,
    allowedTypes: ChannelType[]
  ): NullableString {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || !SNOWFLAKE_REGEX.test(value)) {
      throw new BadRequest(`Invalid ${field}`);
    }

    // channels === null означает, что список не запрашивали — проверяем только формат.
    if (channels) {
      const channel = channels.get(value);
      if (!channel) throw new BadRequest(`${field}: channel not found in this guild`);
      if (!allowedTypes.includes(channel.type)) {
        throw new BadRequest(`${field}: unsupported channel type`);
      }
    }

    return value;
  }
}
