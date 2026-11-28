import {
  ApplicationCommandType,
  Attachment,
  ComponentType,
  MessageContextMenuCommandInteraction,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuBuilder,
} from 'discord.js';
import { Category } from '@discordx/utilities';
import { GlobalFonts } from '@napi-rs/canvas';

import { ContextMenu, Discord, ModalComponent, SkipDefer } from '@/decorators';

import { quoteMessage } from '../../utils/functions/messageQuoting';

GlobalFonts.registerFromPath('./assets/fonts/GoogleSans-Regular.ttf', 'Google Sans Regular');
GlobalFonts.registerFromPath('./assets/fonts/GoogleSans-Italic.ttf', 'Google Sans Italic');

const CUSTOM_QUOTE_PREFIX = 'quote:custom:';
const CUSTOM_QUOTE_NAME = 'Цитата с настройками';

/** файл необязателен: если ничего не загрузили, компонента в ответе может не быть */
function readBackground(interaction: ModalSubmitInteraction): Attachment | undefined {
  try {
    return interaction.fields.getUploadedFiles('background')?.first() ?? undefined;
  } catch {
    return undefined;
  }
}

@Discord()
@Category('General')
export default class QuoteHandlers {
  constructor() {}

  @ContextMenu({
    name: 'quote',
    type: ApplicationCommandType.Message,
    localizationSource: 'COMMANDS.QUOTE'
  })
  async quoteContextHandler(
    interaction: MessageContextMenuCommandInteraction
  ) {
    return quoteMessage(interaction);
  }

  /**
   * Вторая app-команда: тонкая настройка фона и того, чьи имя с аватаром брать.
   * SkipDefer обязателен: interactionCreate автодеферит контекстные меню,
   * а после defer модалку уже не показать.
   */
  @ContextMenu({
    name: CUSTOM_QUOTE_NAME,
    type: ApplicationCommandType.Message,
  })
  @SkipDefer(CUSTOM_QUOTE_NAME)
  async quoteCustomMenu(interaction: MessageContextMenuCommandInteraction) {
    const modal = new ModalBuilder()
      .setCustomId(`${CUSTOM_QUOTE_PREFIX}${interaction.targetMessage.id}`)
      .setTitle('Цитата с настройками')
      .addLabelComponents(
        label =>
          label.setLabel('Фон (необязательно)').setFileUploadComponent({
            type: ComponentType.FileUpload,
            custom_id: 'background',
            required: false,
            min_values: 0,
            max_values: 1,
          }),
        label =>
          label
            .setLabel('Чьи ник и аватар (серверные или личные)')
            .setStringSelectMenuComponent(
              new StringSelectMenuBuilder()
                .setCustomId('identity')
                .addOptions(
                  { label: 'Серверные', value: 'server' },
                  { label: 'Личные', value: 'global' }
                )
            )
      );

    await interaction.showModal(modal);
  }

  @ModalComponent({ id: /^quote:custom:/ })
  async quoteCustomSubmit(interaction: ModalSubmitInteraction) {
    const channel = interaction.channel;
    if (!channel?.isTextBased()) {
      return interaction.reply({ content: 'Канал недоступен.', flags: ['Ephemeral'] });
    }

    const messageId = interaction.customId.slice(CUSTOM_QUOTE_PREFIX.length);
    const targetMessage = await channel.messages.fetch(messageId).catch(() => null);

    if (!targetMessage) {
      return interaction.reply({ content: 'Сообщение не найдено.', flags: ['Ephemeral'] });
    }

    const background = readBackground(interaction);
    const identity = interaction.fields.getStringSelectValues('identity').at(0) ?? 'server';

    await interaction.deferReply();

    try {
      await quoteMessage(interaction, background, {
        targetMessage,
        serverIdentity: identity !== 'global',
      });
    } catch (error) {
      // ответить обязательно: после deferReply молчание выглядит как вечное "думает"
      await interaction
        .editReply({ content: 'Не удалось построить цитату, попробуй ещё раз.' })
        .catch(() => null);

      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}
