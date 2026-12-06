import { createContext, useContext, useEffect, useState } from 'react';
import { useStdout } from 'ink';
import { theme } from '../theme.js';

export const ThemeContext = createContext(theme);
export const useTheme = () => useContext(ThemeContext);

export function useTerminalSize() {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ rows: stdout.rows ?? 30, columns: stdout.columns ?? 80 });
  useEffect(() => {
    const resize = () => setSize({ rows: stdout.rows ?? 30, columns: stdout.columns ?? 80 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  return size;
}
