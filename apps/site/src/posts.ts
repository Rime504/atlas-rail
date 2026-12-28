import posts from './posts.json';

export interface Post {
  slug: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  subtitle: string;
  /** One string per paragraph. */
  body: string[];
  sources: string[];
}

/** Newest first. */
export const POSTS: Post[] = [...posts].sort((a, b) => b.date.localeCompare(a.date));

export const formatDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
