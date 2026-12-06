import { mount } from 'svelte';
import Offline from './Offline.svelte';
import '../app.css';
try {
  const theme = localStorage.getItem('yogilib-theme');
  if (theme === 'light' || theme === 'dark')
    document.documentElement.dataset.theme = theme;
} catch {}
mount(Offline, { target: document.getElementById('app')! });
