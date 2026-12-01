'use strict';
const mongoose = require('mongoose');

const memberSubmissionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    photo: { type: String, default: null }, // base64 data-url or null
    details: {
      yearsOnTeam: { type: String, trim: true, default: '' },
      department: { type: String, trim: true, default: '' },
      hometown: { type: String, trim: true, default: '' },
      occupation: { type: String, trim: true, default: '' },
      joinedYear: { type: String, trim: true, default: '' },
    },
    truths: {
      type: [{ type: String, trim: true, maxlength: 200 }],
      validate: {
        validator: (v) => Array.isArray(v) && v.length >= 1,
        message: 'At least one truth is required.',
      },
    },
    lie: { type: String, required: true, trim: true, maxlength: 200 },
    occupationAlts: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: [],
      validate: {
        validator: (v) => !v || v.length <= 3,
        message: 'Maximum 3 occupation alternatives allowed.',
      },
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model('MemberSubmission', memberSubmissionSchema);
