import { Controller, Get, PathParams, QueryParams, UseBefore } from '@tsed/common';
import { BadRequest, NotFound } from '@tsed/exceptions';
import type { Guild } from 'discord.js';
import { Client } from 'discordx';

import { BotOnline, DevAuthenticated } from '@/api/middlewares';
import { Database } from '@/services';
import { BaseController } from '@/utils/classes';
import { createLazyResolver } from '@/utils/functions';

/** Всё, что в БД считается «использованием команд». */
const INTERACTION_TYPES = `'SIMPLE_COMMAND_MESSAGE', 'CHAT_INPUT_COMMAND_INTERACTION', 'USER_CONTEXT_MENU_COMMAND_INTERACTION', 'MESSAGE_CONTEXT_MENU_COMMAND_INTERACTION'`;

const SNOWFLAKE_REGEX = /^\d{17,20}$/;

const SERIES_DAYS = 14;

interface DailyRow {
  day: string;
  count: number;
}

interface TopRow {
  name: string;
  count: number;
}

interface GuildStatRow {
  guild: string;
  count: number;
}

/**
 * Статистика для веб-панели: по одному серверу и сводка по списку серверов.
 * Всё считается из таблицы Stat (в additionalData записан guild) и Prisma-моделей.
 */
@Controller('/bot')
@UseBefore(BotOnline, DevAuthenticated)
export class BotStatsController extends BaseController {
  private readonly client = createLazyResolver<Client>(Client);
  private readonly db = createLazyResolver<Database>(Database);

  @Get('/guilds/:id/stats')
  async guildStats(@PathParams('id') id: string) {
    if (!SNOWFLAKE_REGEX.test(id)) throw new BadRequest('Invalid guild id');

    const client = await this.client.resolve();
    const guild = await client.guilds.fetch(id).catch(() => null);
    if (!guild) throw new NotFound('Guild not found');

    const db = await this.db.resolve();
    const prisma = db.prisma;

    const since = startOfSeries(SERIES_DAYS);

    const [
      commandsTotal,
      lastInteraction,
      dailyRows,
      topRows,
      settings,
      tempVoiceRooms,
      voiceProfiles,
      starredMessages,
      proposals,
      welcomeImages,
      welcomeMessages,
      pingAnswers,
      channelCount,
    ] = await Promise.all([
      prisma.$queryRawUnsafe<{ count: number }[]>(
        `SELECT COUNT(*)::int AS count FROM "Stat" WHERE "additionalData"->>'guild' = $1 AND type IN (${INTERACTION_TYPES})`,
        id
      ),
      prisma.$queryRawUnsafe<{ last: Date | null }[]>(
        `SELECT MAX("createdAt") AS last FROM "Stat" WHERE "additionalData"->>'guild' = $1 AND type IN (${INTERACTION_TYPES})`,
        id
      ),
      prisma.$queryRawUnsafe<DailyRow[]>(
        `SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
         FROM "Stat"
         WHERE "additionalData"->>'guild' = $1 AND "createdAt" >= $2 AND type IN (${INTERACTION_TYPES})
         GROUP BY 1 ORDER BY 1`,
        id,
        since
      ),
      prisma.$queryRawUnsafe<TopRow[]>(
        `SELECT value AS name, COUNT(*)::int AS count
         FROM "Stat"
         WHERE "additionalData"->>'guild' = $1 AND type IN (${INTERACTION_TYPES})
         GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
        id
      ),
      prisma.guild.findUnique({ where: { id } }),
      prisma.tempVoiceRoom.count({ where: { guildId: id } }),
      prisma.voiceProfile.count({ where: { guildId: id } }),
      prisma.starredMessage.count({ where: { guildId: id } }),
      prisma.proposal.count({ where: { guildId: id } }),
      prisma.welcomeImage.count({ where: { guildId: id } }),
      prisma.welcomeMessage.count({ where: { guildId: id } }),
      prisma.pingAnswer.count({ where: { guildId: id } }),
      guild.channels.fetch().then(channels => channels.size).catch(() => guild.channels.cache.size),
    ]);

    return {
      guild: {
        id: guild.id,
        name: guild.name,
        icon: guild.iconURL({ size: 128 }),
        memberCount: guild.memberCount,
        channelCount,
        roleCount: guild.roles.cache.size,
        boostLevel: guild.premiumTier,
        boostCount: guild.premiumSubscriptionCount ?? 0,
        createdAt: guild.createdAt,
        settingsUpdatedAt: settings?.updatedAt ?? null,
      },
      activity: {
        commandsTotal: commandsTotal[0]?.count ?? 0,
        lastInteractionAt: lastInteraction[0]?.last ?? null,
        daily: fillSeries(dailyRows, SERIES_DAYS),
        topCommands: topRows,
      },
      content: {
        tempVoiceRooms,
        voiceProfiles,
        starredMessages,
        proposals,
        welcomeImages,
        welcomeMessages,
        pingAnswers,
      },
    };
  }

  @Get('/stats/summary')
  async summary(@QueryParams('guildIds') guildIds?: string) {
    const ids = (guildIds ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);

    if (ids.length > 100) throw new BadRequest('Too many guilds in guildIds');
    for (const id of ids) {
      if (!SNOWFLAKE_REGEX.test(id)) throw new BadRequest(`Invalid guild id: ${id}`);
    }

    const client = await this.client.resolve();

    // Без guildIds считаем по всем серверам бота — это нужно странице разработчика.
    const guilds = ids.length
      ? ids
          .map(id => client.guilds.cache.get(id))
          .filter((guild): guild is Guild => Boolean(guild))
      : [...client.guilds.cache.values()];

    const targetIds = guilds.map(guild => guild.id);

    if (targetIds.length === 0) {
      return {
        totals: { guilds: 0, members: 0, commands: 0, activeUsers: 0, lastInteractionAt: null },
        guilds: [],
        activity: { daily: fillSeries([], SERIES_DAYS), topCommands: [] },
      };
    }

    const db = await this.db.resolve();
    const prisma = db.prisma;

    const since = startOfSeries(SERIES_DAYS);

    const [perGuildRows, dailyRows, topRows, usersRow, lastRow] = await Promise.all([
      prisma.$queryRawUnsafe<GuildStatRow[]>(
        `SELECT "additionalData"->>'guild' AS guild, COUNT(*)::int AS count
         FROM "Stat"
         WHERE "additionalData"->>'guild' = ANY($1::text[]) AND type IN (${INTERACTION_TYPES})
         GROUP BY 1`,
        targetIds
      ),
      prisma.$queryRawUnsafe<DailyRow[]>(
        `SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
         FROM "Stat"
         WHERE "additionalData"->>'guild' = ANY($1::text[]) AND "createdAt" >= $2 AND type IN (${INTERACTION_TYPES})
         GROUP BY 1 ORDER BY 1`,
        targetIds,
        since
      ),
      prisma.$queryRawUnsafe<TopRow[]>(
        `SELECT value AS name, COUNT(*)::int AS count
         FROM "Stat"
         WHERE "additionalData"->>'guild' = ANY($1::text[]) AND type IN (${INTERACTION_TYPES})
         GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
        targetIds
      ),
      prisma.$queryRawUnsafe<{ users: number }[]>(
        `SELECT COUNT(DISTINCT "additionalData"->>'user')::int AS users
         FROM "Stat"
         WHERE "additionalData"->>'guild' = ANY($1::text[]) AND type IN (${INTERACTION_TYPES})`,
        targetIds
      ),
      prisma.$queryRawUnsafe<{ last: Date | null }[]>(
        `SELECT MAX("createdAt") AS last
         FROM "Stat"
         WHERE "additionalData"->>'guild' = ANY($1::text[]) AND type IN (${INTERACTION_TYPES})`,
        targetIds
      ),
    ]);

    const perGuild = new Map(perGuildRows.map(row => [row.guild, row.count]));
    const commandsTotal = perGuildRows.reduce((sum, row) => sum + row.count, 0);

    return {
      totals: {
        guilds: guilds.length,
        members: guilds.reduce((sum, guild) => sum + guild.memberCount, 0),
        commands: commandsTotal,
        activeUsers: usersRow[0]?.users ?? 0,
        lastInteractionAt: lastRow[0]?.last ?? null,
      },
      guilds: guilds
        .map(guild => ({
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 128 }),
          memberCount: guild.memberCount,
          commands: perGuild.get(guild.id) ?? 0,
        }))
        .sort((first, second) => second.commands - first.commands),
      activity: {
        daily: fillSeries(dailyRows, SERIES_DAYS),
        topCommands: topRows,
      },
    };
  }
}

/** Начало окна серии: полночь (SERIES_DAYS - 1) дней назад. */
function startOfSeries(days: number): Date {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - (days - 1));
  return date;
}

/** Дополняем серию нулями, чтобы на графике были все дни, а не только «активные». */
function fillSeries(rows: DailyRow[], days: number): { date: string, count: number }[] {
  const byDay = new Map(rows.map(row => [row.day, row.count]));
  const series: { date: string, count: number }[] = [];

  const cursor = startOfSeries(days);
  for (let index = 0; index < days; index++) {
    const key = cursor.toISOString().slice(0, 10);
    series.push({ date: key, count: byDay.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return series;
}
