import React from 'react';
import { useColorMode } from '@docusaurus/theme-common';
import useIsBrowser from '@docusaurus/useIsBrowser';
import IconDarkMode from '@theme/Icon/DarkMode';
import IconLightMode from '@theme/Icon/LightMode';
import styles from './styles.module.css';

export default function NavbarColorModeToggle({ className }) {
  const ready = useIsBrowser();
  const { colorMode, setColorMode } = useColorMode();
  const other = colorMode === 'dark' ? 'light' : 'dark';
  const change = () => {
    const computer = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    setColorMode(other === computer ? null : other);
  };
  const label = `Switch to ${other} mode`;
  return (
    <div className={`${styles.toggle} ${className ?? ''}`}>
      <button type="button" className={`clean-btn ${styles.button}`} onClick={change} disabled={!ready} title={label} aria-label={label}>
        <IconLightMode aria-hidden className={styles.sun} />
        <IconDarkMode aria-hidden className={styles.moon} />
      </button>
    </div>
  );
}
