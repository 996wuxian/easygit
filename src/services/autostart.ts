import { invokeCommand } from './git';

export const getAutostartEnabled = () => invokeCommand<boolean>('get_autostart_enabled');

export const setAutostartEnabled = (enabled: boolean) =>
  invokeCommand<boolean>('set_autostart_enabled', { enabled });
