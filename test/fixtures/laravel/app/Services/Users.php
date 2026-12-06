<?php
namespace App\Services;
use App\Models\User;
class Users {
    public function find(): User {
        return new User;
    }
}
