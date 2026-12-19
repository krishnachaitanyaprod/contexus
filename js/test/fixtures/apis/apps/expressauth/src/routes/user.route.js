const express = require('express');
const passport = require('passport');
const { body } = require('express-validator');
const auth = require('../middlewares/auth');
const validate = require('../middlewares/validate');
const { userValidation } = require('../validations');
const userController = require('../controllers/user.controller');

const router = express.Router();

router.post('/', auth('manageUsers'), validate(userValidation.createUser), userController.createUser);
router.delete('/:userId', auth('manageUsers'), validate(userValidation.deleteUser), userController.deleteUser);
router.get('/account', auth(), userController.account);
router.post('/login', passport.authenticate('local', { session: false }), [body('email').isEmail().normalizeEmail(), body('password').isLength({ min: 8 })], userController.login);

module.exports = router;
