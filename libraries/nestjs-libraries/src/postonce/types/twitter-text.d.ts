// Minimal types for the part of twitter-text PostOnce uses (the package ships none).
declare module 'twitter-text' {
  interface ParsedTweet {
    weightedLength: number;
    valid: boolean;
    permillage: number;
  }
  const twitterText: { parseTweet(text: string): ParsedTweet };
  export default twitterText;
}
