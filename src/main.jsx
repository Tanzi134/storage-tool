import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './style.css';

// When the login has expired, every request answers 401: go to the login page.
const request = window.fetch;
window.fetch = async (...args) => {
  const res = await request(...args);
  if (res.status === 401 && !String(args[0]).includes('/api/login')) location.href = '/login';
  return res;
};

createRoot(document.getElementById('root')).render(<App />);
