import React, { useState, useEffect } from 'react';
import { Theme, ThemeContext } from './appContexts';

const applyThemeToDom = (targetTheme: Theme) => {
  try {
    const root = document.documentElement;
    if (targetTheme === 'dark') {
      root.classList.add('dark');
      root.classList.remove('light');
      root.style.colorScheme = 'dark';
      root.style.backgroundColor = '#0b1710';
    } else {
      root.classList.remove('dark');
      root.classList.add('light');
      root.style.colorScheme = 'light';
      root.style.backgroundColor = '#f6faf7';
    }
    const targetColor = targetTheme === 'dark' ? '#0d1d14' : '#ffffff';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', targetColor);
    });
    const statusBarMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (statusBarMeta) {
      statusBarMeta.setAttribute('content', targetTheme === 'dark' ? 'black-translucent' : 'default');
    }
  } catch {
    // ignore
  }
};

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('vigo_theme');
      const initial: Theme = saved === 'dark' ? 'dark' : 'light';
      applyThemeToDom(initial);
      return initial;
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    applyThemeToDom(theme);
    try {
      localStorage.setItem('vigo_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = () => {
    setThemeState((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
  };

  return (
    <ThemeContext.Provider value={{ theme, isDark: theme === 'dark', toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

