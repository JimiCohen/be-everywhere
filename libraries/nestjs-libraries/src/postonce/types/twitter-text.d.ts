// Minimal types for the part of twitter-text PostOnce uses (the package ships none).
declare module 'twitter-text' {
  interface ParsedTweet {
    weightedLength: number;
    valid: boolean;
    permillage: number;
  }
  interface FoundUrl {
    url: string;
    indices: [number, number];
  }
  const twitterText: { parseTweet(text: string): ParsedTweet; extractUrlsWithIndices(text: string): FoundUrl[] };
  export default twitterText;
}
