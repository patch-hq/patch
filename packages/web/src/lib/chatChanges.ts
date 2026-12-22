// The changes a person makes to a chat from a button: each is stored on the device and shows at once.
import { submitChange } from '@patch/client';

export const pinChat = (chatId: string, pinned: boolean): void => {
  void submitChange('chat.pin', { chatId, pinned });
};

export const unsnoozeChat = (chatId: string): void => {
  void submitChange('chat.snooze', { chatId, snoozedUntil: null });
};

export const setArchived = (chatId: string, archived: boolean): void => {
  void submitChange('chat.archive', { chatId, archived });
};
