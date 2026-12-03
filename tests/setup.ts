// Jest Setup File
// Configure test environment and global settings

import { config } from 'dotenv';
import { _resetFieldInfoStore } from '../src/services/picklist.cache';

// Load environment variables from .env file if it exists
config();

// Set test timeout for longer-running API tests
jest.setTimeout(30000);

// Global test setup
beforeAll(() => {
  // Suppress console.log during tests unless explicitly testing logging
  if (process.env.NODE_ENV === 'test' && !process.env.VERBOSE_TESTS) {
    console.log = jest.fn();
    console.warn = jest.fn();
    console.error = jest.fn();
  }
});

// The field info (picklist) cache is process-wide and keyed by tenant, and
// most handler tests share one fake tenant: start every test with it empty.
beforeEach(() => {
  _resetFieldInfoStore();
});

// Global test cleanup
afterAll(() => {
  // Any cleanup operations
}); 